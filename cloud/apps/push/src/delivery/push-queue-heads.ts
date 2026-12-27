import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'

// accept() caps expires_at at due_at + TTL, so older due_at is expired: scans skip an unpruned backlog.
export const DELIVERY_TTL_MS = PUSH_LIMITS.notificationTtlSeconds * 1000
const EXPIRED_HEADS_PER_PASS = 200
const SEAT_ATTEMPTS = 3

// A registration's head is the one row its next send comes from: the leased row, or else the first
// live row by (due_at, created_at, batch_id). `runnable_at` marks it with the time it could first
// be sent; every other row holds NULL. Whoever changes a registration's rows takes this lock first,
// then its row locks. accept() already holds the host lock by then; nobody takes that one after it.
export async function lockRegistration(tx: PushDatabase, registrationId: string): Promise<void> {
  await tx.lockQuotaScope(registrationLockKey(registrationId))
}

// The key claims have always used, so every revision excludes every other.
export function registrationLockKey(registrationId: string): string {
  return `push-device:${registrationId}`
}

// Moves the mark to the row that should hold it. Needs the registration lock, taken in an earlier
// statement: one READ COMMITTED statement that waits for a lock still reads its old snapshot.
export async function seatHead(
  tx: PushDatabase,
  registrationId: string,
  now: number
): Promise<void> {
  for (let attempt = 0; attempt < SEAT_ATTEMPTS; attempt++) {
    const [head] = await tx.query(
      'SELECT batch_id, runnable_at, lease_until FROM push_delivery_batches WHERE registration_id = ? AND runnable_at IS NOT NULL',
      [registrationId]
    )
    if (head && Number(head.lease_until) > now) {
      return
    }
    const [first] = await tx.query(
      `SELECT batch_id, due_at FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending' AND expires_at > ? AND due_at > ?
      ORDER BY due_at, created_at, batch_id LIMIT 1`,
      [registrationId, now, now - DELIVERY_TTL_MS]
    )
    if (head && first && head.batch_id === first.batch_id) {
      // The previous revision can postpone a retry without moving the time on its mark.
      if (Number(first.due_at) <= Number(head.runnable_at)) {
        return
      }
    } else if (head) {
      // Before the new mark: the unique index allows one at a time.
      await tx.query('UPDATE push_delivery_batches SET runnable_at = NULL WHERE batch_id = ?', [
        head.batch_id
      ])
    }
    if (!first) {
      return
    }
    const [marked] = await tx.query(
      'UPDATE push_delivery_batches SET runnable_at = ? WHERE batch_id = ?',
      [Math.max(now, Number(first.due_at)), first.batch_id]
    )
    // The previous revision deletes without the registration lock, so the chosen row can be gone.
    if (Number(marked?.changes ?? 0) > 0) {
      return
    }
  }
}

// Where a row due now would go: `alone` rows are inserted already marked, `behind` a head that keeps
// its place they need no mark, and otherwise seatHead has to choose once the row is in. A revision
// that does not keep the marks can leave one on a row it has sent, which seatHead must move first.
export async function placeForNewRow(
  tx: PushDatabase,
  registrationId: string,
  now: number
): Promise<QueuePlace> {
  const [queue] = await tx.query(`SELECT ${PLACE_COLUMNS}`, placeParams(registrationId, now))
  return placeFrom(queue)
}

export type QueuePlace = 'alone' | 'behind' | 'undecided'

// The same answer as columns, for a caller that has more to read in the same round trip.
export const PLACE_COLUMNS = `EXISTS (SELECT 1 FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending') AS occupied,
    EXISTS (SELECT 1 FROM push_delivery_batches WHERE registration_id = ? AND runnable_at IS NOT NULL AND (lease_until > ? OR (due_at < ? AND expires_at > ?))) AS settled,
    EXISTS (SELECT 1 FROM push_delivery_batches WHERE registration_id = ? AND runnable_at IS NOT NULL AND state <> 'pending') AS stale`

export function placeParams(registrationId: string, now: number): unknown[] {
  return [registrationId, registrationId, now, now, now, registrationId]
}

export function placeFrom(queue: SqlRow | undefined): QueuePlace {
  if (Number(queue?.stale)) {
    return 'undecided'
  }
  if (!Number(queue?.occupied)) {
    return 'alone'
  }
  return Number(queue?.settled) ? 'behind' : 'undecided'
}

// Deletes heads that expired unsent and promotes the row behind each in the same transaction.
export async function reapExpiredHeads(
  database: PushDatabase,
  now: number
): Promise<{ deleted: number; saturated: boolean }> {
  const expired = await database.query(
    'SELECT registration_id FROM push_delivery_batches WHERE runnable_at IS NOT NULL AND expires_at <= ? AND lease_until <= ? ORDER BY expires_at LIMIT ?',
    [now, now, EXPIRED_HEADS_PER_PASS]
  )
  let deleted = 0
  for (const row of expired) {
    const registrationId = String(row.registration_id)
    deleted += await database.transaction(async (tx) => {
      // A busy registration is being served, which moves the mark on its own.
      if (!(await tx.tryLockScope(registrationLockKey(registrationId)))) {
        return 0
      }
      const [result] = await tx.query(
        'DELETE FROM push_delivery_batches WHERE registration_id = ? AND runnable_at IS NOT NULL AND expires_at <= ? AND lease_until <= ?',
        [registrationId, now, now]
      )
      await seatHead(tx, registrationId, now)
      return Number(result?.changes ?? 0)
    })
  }
  return { deleted, saturated: expired.length === EXPIRED_HEADS_PER_PASS && deleted > 0 }
}
