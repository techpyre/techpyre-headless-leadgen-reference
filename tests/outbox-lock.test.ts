import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BACKOFF_POLICY } from "../src/lib/backoff.ts";
import { flushDueWithOutboxLock, recoverOutboxWithLock, type WebLockManagerLike } from "../src/lib/outboxLock.ts";
import { createQueueRecord, markInFlight, MemoryLeadQueueStore } from "../src/lib/queue.ts";
import type { LeadPayload, QueueRecord } from "../src/types/lead.ts";

class FakeLockManager implements WebLockManagerLike {
  readonly held = new Set<string>();

  async request<T>(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T> {
    if (this.held.has(name)) {
      if (options.ifAvailable) return callback(null);
      throw new Error(`Lock ${name} già occupato`);
    }
    this.held.add(name);
    try {
      return await callback({ name, mode: "exclusive" });
    } finally {
      this.held.delete(name);
    }
  }
}

const payload: LeadPayload = {
  idempotencyKey: "9c1e2a3b-4d5f-4678-9012-abcdef123456",
  submittedAt: "2026-06-15T10:00:00.000Z",
  source: "kinetix-x400-feasibility-form",
  contact: {
    fullName: "Giulia Ferrari",
    role: "Responsabile Qualità",
    company: "Officine Meccaniche Esempio S.p.A.",
    email: "g.ferrari@officine-esempio.it",
    vatNumber: "00743110157",
  },
  consent: { privacy: true, acceptedAt: "2026-06-15T10:00:00.000Z" },
  roi: null,
};

test("flushDueWithOutboxLock trattiene il lock finché deliver() non termina e lo rilascia al termine", async () => {
  const locks = new FakeLockManager();
  const record = createQueueRecord(payload, { body: "{}", signature: "sha256=00", signatureTimestamp: 0 }, DEFAULT_BACKOFF_POLICY, 1_000);
  const inFlight = new Set<string>();

  let releaseDelivery!: () => void;
  const deliveryGate = new Promise<void>((resolve) => {
    releaseDelivery = resolve;
  });

  let tab1Calls = 0;
  let tab2Calls = 0;

  const tab1Flush = flushDueWithOutboxLock({
    locks,
    getRecords: () => [record],
    inFlight,
    now: 1_000,
    deliver: async () => {
      tab1Calls += 1;
      await deliveryGate;
    },
  });

  // Yield a microtask so tab1 enters the lock callback and starts deliver().
  await Promise.resolve();
  assert.equal(locks.held.size, 1);

  const tab2Acquired = await flushDueWithOutboxLock({
    locks,
    getRecords: () => [record],
    inFlight: new Set<string>(),
    now: 1_000,
    deliver: async () => {
      tab2Calls += 1;
    },
  });

  assert.equal(tab2Acquired, false);
  assert.equal(tab1Calls, 1);
  assert.equal(tab2Calls, 0);
  assert.equal(locks.held.size, 1);

  releaseDelivery();
  const tab1Acquired = await tab1Flush;
  assert.equal(tab1Acquired, true);
  assert.equal(locks.held.size, 0);

  const afterRelease = await flushDueWithOutboxLock({
    locks,
    getRecords: () => [record],
    inFlight: new Set<string>(),
    now: 1_000,
    deliver: async () => {
      tab2Calls += 1;
    },
  });
  assert.equal(afterRelease, true);
  assert.equal(tab2Calls, 1);
});

test("recoverOutboxWithLock non ripristina record IN_FLIGHT mentre un'altra scheda detiene il lock", async () => {
  const locks = new FakeLockManager();
  const store = new MemoryLeadQueueStore();
  const base = createQueueRecord(payload, { body: "{}", signature: "sha256=00", signatureTimestamp: 0 }, DEFAULT_BACKOFF_POLICY, 1_000);
  const active = markInFlight(base, { body: "{}", signature: "sha256=ab", signatureTimestamp: 1_001 }, 1_100);
  await store.put(active);

  let releaseWorker!: () => void;
  const workerGate = new Promise<void>((resolve) => {
    releaseWorker = resolve;
  });

  const activeWorker = flushDueWithOutboxLock({
    locks,
    getRecords: () => [
      createQueueRecord(
        { ...payload, idempotencyKey: "11111111-2222-4333-8444-555555555555" },
        { body: "{}", signature: "sha256=00", signatureTimestamp: 0 },
        DEFAULT_BACKOFF_POLICY,
        1_000,
      ),
    ],
    inFlight: new Set<string>(),
    now: 1_000,
    deliver: async () => workerGate,
  });
  await Promise.resolve();

  const whileBusy = await recoverOutboxWithLock({ locks, store, now: 2_000 });
  assert.equal(whileBusy.acquiredLock, false);
  assert.equal(whileBusy.recoveredCount, 0);
  assert.equal((await store.get(active.id))?.status, "IN_FLIGHT");

  releaseWorker();
  await activeWorker;

  const afterCrash = await recoverOutboxWithLock({ locks, store, now: 3_000 });
  assert.equal(afterCrash.acquiredLock, true);
  assert.equal(afterCrash.recoveredCount, 1);
  assert.equal((await store.get(active.id))?.status, "QUEUED_FOR_RETRY");
});

test("flushDueWithOutboxLock rilascia il lock anche se una consegna rifiuta la Promise", async () => {
  const locks = new FakeLockManager();
  const record: QueueRecord = createQueueRecord(
    payload,
    { body: "{}", signature: "sha256=00", signatureTimestamp: 0 },
    DEFAULT_BACKOFF_POLICY,
    1_000,
  );

  const acquired = await flushDueWithOutboxLock({
    locks,
    getRecords: () => [record],
    inFlight: new Set<string>(),
    now: 1_000,
    deliver: async () => {
      throw new Error("Errore simulato");
    },
  });

  assert.equal(acquired, true);
  assert.equal(locks.held.size, 0);
});
