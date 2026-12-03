import type { LeadQueueStore, QueueRecord } from "../types/lead.ts";
import { isDue, recoverInterrupted } from "./queue.ts";

export const OUTBOX_LOCK_NAME = "kinetix-outbox-worker";

export interface WebLockManagerLike {
  request<T>(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T>;
}

/**
 * Esegue `work` tenendo il Web Lock `lockName` aperto per tutta la durata
 * della Promise restituita. Ritorna `false` se un'altra scheda detiene già il lock.
 */
export async function runWithOutboxLock(
  locks: WebLockManagerLike | undefined,
  work: () => Promise<void>,
  lockName = OUTBOX_LOCK_NAME,
): Promise<boolean> {
  if (!locks?.request) {
    await work();
    return true;
  }

  let enteredCallback = false;
  try {
    return await locks.request(lockName, { ifAvailable: true }, async (lock) => {
      enteredCallback = true;
      if (!lock) return false;
      await work();
      return true;
    });
  } catch (error) {
    if (enteredCallback) throw error;
    await work();
    return true;
  }
}

/**
 * Consegna in sicurezza i record dovuti trattenendo il Web Lock fino al
 * completamento (Promise.allSettled) di tutte le consegne avviate.
 */
export async function flushDueWithOutboxLock({
  locks,
  getRecords,
  inFlight,
  deliver,
  now = Date.now(),
  lockName = OUTBOX_LOCK_NAME,
}: {
  locks: WebLockManagerLike | undefined;
  getRecords: () => Iterable<QueueRecord>;
  inFlight: ReadonlySet<string>;
  deliver: (record: QueueRecord) => Promise<void>;
  now?: number;
  lockName?: string;
}): Promise<boolean> {
  return runWithOutboxLock(
    locks,
    async () => {
      const tasks: Promise<void>[] = [];
      for (const record of getRecords()) {
        if (isDue(record, now) && !inFlight.has(record.id)) {
          tasks.push(deliver(record));
        }
      }
      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }
    },
    lockName,
  );
}

/**
 * Legge l'outbox al bootstrap e ripristina i record `IN_FLIGHT` interrotti solo
 * se nessun'altra scheda sta detenendo il lock del worker (`lock !== null`).
 */
export async function recoverOutboxWithLock({
  locks,
  store,
  now = Date.now(),
  lockName = OUTBOX_LOCK_NAME,
}: {
  locks: WebLockManagerLike | undefined;
  store: LeadQueueStore;
  now?: number;
  lockName?: string;
}): Promise<{ records: QueueRecord[]; recoveredCount: number; acquiredLock: boolean }> {
  const readAndRecover = async (canRecover: boolean) => {
    const stored = await store.getAll();
    if (!canRecover) {
      return { records: stored, recoveredCount: 0, acquiredLock: false };
    }
    const next: QueueRecord[] = [];
    let recoveredCount = 0;
    for (const record of stored) {
      const updated = recoverInterrupted(record, now);
      next.push(updated);
      if (updated !== record) {
        recoveredCount += 1;
        await store.put(updated);
      }
    }
    return { records: next, recoveredCount, acquiredLock: true };
  };

  if (!locks?.request) {
    return readAndRecover(true);
  }

  let enteredCallback = false;
  try {
    return await locks.request(lockName, { ifAvailable: true }, async (lock) => {
      enteredCallback = true;
      return readAndRecover(lock !== null);
    });
  } catch (error) {
    if (enteredCallback) throw error;
    return readAndRecover(true);
  }
}
