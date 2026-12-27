import { randomUUID } from 'node:crypto'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'
import type { AlertIdKey } from './alert-id-key.js'
import { otherTextHolder, TEXT_HOLDER_FIRST_MS, type AlertTextMemory } from './alert-text-memory.js'
import {
  parsePushDeliveryPayload,
  savedCollapseId,
  type PushDeliveryPayload
} from './push-delivery-payload.js'
import { isDismissedAlert } from './push-queued-dismissal.js'
import { DELIVERY_TTL_MS, registrationLockKey, seatHead } from './push-queue-heads.js'
import { WORKER_DRAINS } from './push-worker-concurrency.js'

export const DELIVERY_LEASE_MS = 30_000
// Every peer drain can hold one head, so a page this long always reaches past them.
const CANDIDATES_PER_PAGE = WORKER_DRAINS
const SCANS_PER_CLAIM = 12
export const SWEEP_INTERVAL_MS = 1000
const RECENT_MS = 1000

export type QueuedPushDelivery = {
  id: string
  registrationId: string
  hostFingerprint: string
  notification: PushDeliveryPayload
  collapseId: string
  expiresAt: number
  lease: string
  attempts: number
  // Since its registration could first be served, so a phone's own queue does not count.
  waitedMs: number
}

// Reads a page of runnable rows and locks the first registration nobody else holds. Claims that run
// together all start at the same oldest rows, so trying one lock per round trip made each wait out
// the others. `free` must not sort: it stops at the first lock it gets only while reading in order.
// A row whose text another instance holds is skipped at first, unless it could expire meanwhile.
function scanSql(tx: PushDatabase): string {
  const lock =
    tx.dialect === 'postgres'
      ? `pg_try_advisory_xact_lock(hashtext('${registrationLockKey('')}' || registration_id))`
      : 'TRUE'
  return `WITH ready AS MATERIALIZED (
    SELECT registration_id, runnable_at, batch_id FROM push_delivery_batches
    WHERE runnable_at IS NOT NULL AND (runnable_at, batch_id) > (?, ?) AND runnable_at <= ? AND lease_until <= ? AND expires_at > ?
      AND (lease_until > 0 OR lease_token IS NULL OR lease_token = ? OR runnable_at <= ? OR expires_at <= ?)
    ORDER BY runnable_at, batch_id LIMIT ${CANDIDATES_PER_PAGE}
  ), free AS MATERIALIZED (SELECT batch_id FROM ready WHERE ${lock} LIMIT 1)
  SELECT ready.*, free.batch_id AS locked_id FROM ready LEFT JOIN free ON TRUE ORDER BY runnable_at, batch_id`
}

// Leases runnable rows. A finished row leaves dead index entries that every scan re-reads until no
// open transaction could still see them, and with one old transaction those pile up by the thousand.
// So most scans start where the last one found nothing older waiting. Once a second a sweep reads the
// whole window, for rows that surface behind that point: lapsed leases, slow commits, skewed clocks.
export class PushQueueClaims {
  private floor = 0
  private sweptAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly ids: AlertIdKey,
    private readonly texts?: AlertTextMemory
  ) {}

  async claim(tx: PushDatabase, now: number): Promise<QueuedPushDelivery | null> {
    const sweep = Math.abs(now - this.sweptAt) >= SWEEP_INTERVAL_MS
    if (sweep) {
      this.sweptAt = now
    }
    const floor = this.floor
    let after = { runnableAt: sweep ? now - DELIVERY_TTL_MS : floor, id: '' }
    for (let scan = 0; scan < SCANS_PER_CLAIM; scan++) {
      const candidates = await tx.query(scanSql(tx), [
        after.runnableAt,
        after.id,
        now,
        now,
        now,
        this.texts?.holder ?? '',
        now - TEXT_HOLDER_FIRST_MS,
        now + TEXT_HOLDER_FIRST_MS
      ])
      // Another scan moving the floor meanwhile may know of older rows than this one read.
      if (scan === 0 && (sweep || this.floor === floor)) {
        this.floor = Math.min(Number(candidates[0]?.runnable_at ?? Infinity), now - RECENT_MS)
      }
      const locked = candidates.find((candidate) => candidate.batch_id === candidate.locked_id)
      const row = locked && (await this.firstRow(tx, String(locked.registration_id), now))
      if (row) {
        return await this.lease(tx, row, now)
      }
      const last = locked ?? candidates.at(-1)
      if (!last || (!locked && candidates.length < CANDIDATES_PER_PAGE)) {
        return null
      }
      after = { runnableAt: Number(last.runnable_at), id: String(last.batch_id) }
    }
    return null
  }

  // The mark only says where to look. The row to send is read again in a statement that starts with
  // the registration lock held, so it sees every committed lease, marked or not.
  private async firstRow(
    tx: PushDatabase,
    registrationId: string,
    now: number
  ): Promise<SqlRow | null> {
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
    // Again, since this may not be the row the scan saw.
    const early =
      Number(first?.runnable_at ?? now) > now - TEXT_HOLDER_FIRST_MS &&
      Number(first?.expires_at) > now + TEXT_HOLDER_FIRST_MS
    const left = due && early && otherTextHolder(first, this.texts?.holder)
    return due && !left ? first : null
  }

  private async lease(
    tx: PushDatabase,
    row: SqlRow,
    now: number
  ): Promise<QueuedPushDelivery | null> {
    const id = String(row.batch_id)
    const notification = parsePushDeliveryPayload(String(row.payload_json))
    const registrationId = String(row.registration_id)
    const host = String(row.host_fingerprint)
    const collapseId = savedCollapseId(notification, host, this.ids)
    if (await isDismissedAlert(tx, host, notification, this.ids.lookupId(collapseId))) {
      // Not a row the previous revision has just sent: that one holds the alert's receipt.
      await tx.query(
        "DELETE FROM push_delivery_batches WHERE batch_id = ? AND state = 'pending' AND lease_until <= ?",
        [row.batch_id, now]
      )
      this.texts?.forget(id)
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
    // Taken because it would expire soon, a row says nothing about its holder.
    const waited = Number(row.runnable_at ?? now) <= now - TEXT_HOLDER_FIRST_MS
    const lateHolder = waited && otherTextHolder(row, this.texts?.holder)
    if (lateHolder) {
      // Or each alert behind this one would wait for it again.
      await tx.query(
        'UPDATE push_delivery_batches SET lease_token = NULL WHERE registration_id = ? AND lease_token = ?',
        [registrationId, lateHolder]
      )
    }
    if (!notification.sealedId) {
      // An earlier revision's row still has everything, and a retry would save it without.
      this.texts?.hold(id, notification, Number(row.expires_at), now)
    }
    return {
      id,
      registrationId,
      hostFingerprint: host,
      notification: this.texts?.take(id, notification) ?? notification,
      collapseId,
      expiresAt: Number(row.expires_at),
      lease,
      attempts: Number(row.attempts) + 1,
      waitedMs: Math.max(0, now - Number(row.runnable_at ?? now))
    }
  }
}
