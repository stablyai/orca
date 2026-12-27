import { randomUUID } from 'node:crypto'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'
import { parsePushDeliveryPayload } from './push-delivery-payload.js'
import { isDismissedAlert } from './push-queued-dismissal.js'
import { DELIVERY_TTL_MS, registrationLockKey, seatHead } from './push-queue-heads.js'
import { WORKER_DRAINS } from './push-worker-concurrency.js'

export const DELIVERY_LEASE_MS = 30_000
// Every peer drain can hold one head, so a page this long always reaches past them.
const CANDIDATES_PER_PAGE = WORKER_DRAINS
const CANDIDATE_PAGES = 2
export const SWEEP_INTERVAL_MS = 1000
const RECENT_MS = 1000

export type QueuedPushDelivery = {
  id: string
  registrationId: string
  hostFingerprint: string
  notification: PushNotification & { receipt?: string }
  expiresAt: number
  lease: string
  attempts: number
  // Since its registration could first be served, so a phone's own queue does not count.
  waitedMs: number
}

// Leases runnable rows. A finished row leaves dead index entries that every scan re-reads until no
// open transaction could still see them, and with one old transaction those pile up by the thousand.
// So most scans start where the last one found nothing older waiting. Once a second a sweep reads the
// whole window, for rows that surface behind that point: lapsed leases, slow commits, skewed clocks.
export class PushQueueClaims {
  private floor = 0
  private sweptAt = Number.NEGATIVE_INFINITY

  async claim(tx: PushDatabase, now: number): Promise<QueuedPushDelivery | null> {
    const sweep = Math.abs(now - this.sweptAt) >= SWEEP_INTERVAL_MS
    if (sweep) {
      this.sweptAt = now
    }
    const floor = this.floor
    let after = { runnableAt: sweep ? now - DELIVERY_TTL_MS : floor, id: '' }
    for (let page = 0; page < CANDIDATE_PAGES; page++) {
      const candidates = await tx.query(
        `SELECT registration_id, runnable_at, batch_id FROM push_delivery_batches
        WHERE runnable_at IS NOT NULL AND (runnable_at, batch_id) > (?, ?) AND runnable_at <= ? AND lease_until <= ? AND expires_at > ?
        ORDER BY runnable_at, batch_id LIMIT ${CANDIDATES_PER_PAGE}`,
        [after.runnableAt, after.id, now, now, now]
      )
      // Another scan moving the floor meanwhile may know of older rows than this one read.
      if (page === 0 && (sweep || this.floor === floor)) {
        this.floor = Math.min(Number(candidates[0]?.runnable_at ?? Infinity), now - RECENT_MS)
      }
      for (const candidate of candidates) {
        const row = await this.lockFirstRow(tx, String(candidate.registration_id), now)
        if (row) {
          return await this.lease(tx, row, now)
        }
      }
      const last = candidates.at(-1)
      if (!last || candidates.length < CANDIDATES_PER_PAGE) {
        return null
      }
      after = { runnableAt: Number(last.runnable_at), id: String(last.batch_id) }
    }
    return null
  }

  // The mark only says where to look. The row to send is read again under the registration lock,
  // where committed leases are visible, including one the previous revision took on an unmarked row.
  private async lockFirstRow(
    tx: PushDatabase,
    registrationId: string,
    now: number
  ): Promise<SqlRow | null> {
    if (!(await tx.tryLockScope(registrationLockKey(registrationId)))) {
      return null
    }
    const [first] = await tx.query(
      `SELECT queued.*, EXISTS (SELECT 1 FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending' AND lease_until > 0 AND lease_until > ?) AS busy
      FROM push_delivery_batches queued WHERE batch_id = (SELECT batch_id FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending' AND expires_at > ? AND due_at > ? ORDER BY due_at, created_at, batch_id LIMIT 1)`,
      [registrationId, now, registrationId, now, now - DELIVERY_TTL_MS]
    )
    if (Number(first?.busy)) {
      return null
    }
    const due = first !== undefined && Number(first.due_at) <= now
    if (!due || first.runnable_at === null) {
      await seatHead(tx, registrationId, now)
    }
    return due ? first : null
  }

  private async lease(
    tx: PushDatabase,
    row: SqlRow,
    now: number
  ): Promise<QueuedPushDelivery | null> {
    const notification = parsePushDeliveryPayload(String(row.payload_json))
    const registrationId = String(row.registration_id)
    if (await isDismissedAlert(tx, String(row.host_fingerprint), notification)) {
      // Not a row the previous revision has just sent: that one holds the alert's receipt.
      await tx.query(
        "DELETE FROM push_delivery_batches WHERE batch_id = ? AND state = 'pending' AND lease_until <= ?",
        [row.batch_id, now]
      )
      await seatHead(tx, registrationId, now)
      return null
    }
    const lease = randomUUID()
    // renew() takes no registration lock, so a late one can revive the lease this claim saw lapse. Nor
    // does the previous revision's finish, which can have sent or postponed the row since it was read.
    const [leased] = await tx.query(
      `UPDATE push_delivery_batches SET lease_token = ?, lease_until = ?, attempts = attempts + 1
      WHERE batch_id = ? AND lease_until <= ? AND state = 'pending' AND due_at <= ?`,
      [lease, now + DELIVERY_LEASE_MS, row.batch_id, now, now]
    )
    if (Number(leased?.changes ?? 0) === 0) {
      return null
    }
    return {
      id: String(row.batch_id),
      registrationId,
      hostFingerprint: String(row.host_fingerprint),
      notification,
      expiresAt: Number(row.expires_at),
      lease,
      attempts: Number(row.attempts) + 1,
      waitedMs: Math.max(0, now - Number(row.runnable_at ?? now))
    }
  }
}
