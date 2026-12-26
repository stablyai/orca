import { isDismissedAlert, reconcileQueuedDismissal } from './push-queued-dismissal.js'
import { parsePushDeliveryPayload } from './push-delivery-payload.js'
import {
  DELIVERY_TTL_MS,
  lockRegistration,
  placeForNewRow,
  reapExpiredHeads,
  registrationLockKey,
  seatHead
} from './push-queue-heads.js'
import { createHash, randomUUID } from 'node:crypto'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import { WORKER_DRAINS } from './push-worker-concurrency.js'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'
import { limitPushDatabaseConcurrency } from '../database/push-background-database.js'

const RETENTION_MS = 24 * 60 * 60_000
// One winner plus every other drain holding a device head, so a full set of peers cannot exhaust it.
const CLAIM_CANDIDATE_ATTEMPTS = WORKER_DRAINS
export const PRUNE_BATCH_ROWS = 2_000
export const PRUNE_MAX_BATCHES = 50
export const DELIVERY_LEASE_MS = 30_000
// `saturated` means the batch budget ran out with rows still matching, so a backlog remains.
export type PushPruneSweep = { deleted: number; saturated: boolean }
export type QueuedPushDelivery = {
  id: string
  registrationId: string
  hostFingerprint: string
  notification: PushNotification & { receipt?: string }
  expiresAt: number
  lease: string
  attempts: number
}

export class DurablePushStore {
  private readonly claims: PushDatabase

  constructor(
    private readonly database: PushDatabase,
    private readonly now = Date.now,
    // Claim, finish and prune traffic; accept() and renew() stay on the request-path database.
    private readonly background = database
  ) {
    // Wait outside the background pool so competing claims leave room for lease completion.
    this.claims = limitPushDatabaseConcurrency(background, 3)
  }

  async accept(
    host: string,
    registrationId: string,
    notification: PushNotification,
    hint?: string
  ): Promise<PushSendResult> {
    const now = this.now()
    const kind = notification.kind ?? 'alert'
    const eventId = createHash('sha256')
      .update(
        JSON.stringify([host, kind, notification.notificationEpoch, notification.notificationSeq])
      )
      .digest('hex')
    const { sound: _sound, kind: _kind, ...content } = notification
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ kind, ...content }))
      .digest('hex')
    return this.database.transaction<PushSendResult>(async (tx) => {
      await tx.lockQuotaScope(`push-events:${host}`)
      const [existing] = await tx.query('SELECT * FROM push_events WHERE event_id = ?', [eventId])
      if (existing && existing.fingerprint !== fingerprint) {
        return { registrationId, status: 'error' }
      }
      const expiresAt = existing
        ? Number(existing.expires_at)
        : Math.min(
            notification.expiresAt ?? Infinity,
            now + PUSH_LIMITS.notificationTtlSeconds * 1000
          )
      if (expiresAt <= now) {
        return { registrationId, status: 'error' }
      }
      if (!existing) {
        const [count] = await tx.query(
          'SELECT COUNT(*) AS total FROM push_events WHERE host_fingerprint = ? AND kind = ? AND created_at > ?',
          [host, kind, now - PUSH_LIMITS.eventQuotaWindowMs]
        )
        if (Number(count?.total ?? 0) >= PUSH_LIMITS.hostEventsPerWindow) {
          return { registrationId, status: 'rate_limited' }
        }
        await tx.query(
          'INSERT INTO push_events(event_id, host_fingerprint, kind, fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
          [eventId, host, kind, fingerprint, now, expiresAt]
        )
      }
      const [recipient] = await tx.query(
        'SELECT receipt_id FROM push_event_recipients WHERE event_id = ? AND registration_id = ?',
        [eventId, registrationId]
      )
      if (recipient) {
        const receiptId = hint === 'request' ? recipient.receipt_id : null
        return {
          registrationId,
          status: 'queued',
          ...(typeof receiptId === 'string' && { receiptId })
        }
      }
      await lockRegistration(tx, registrationId)
      if (await reconcileQueuedDismissal(tx, host, registrationId, notification, now)) {
        return { registrationId, status: 'queued' }
      }
      const place = await placeForNewRow(tx, registrationId, now)
      const batchId = randomUUID()
      const receipt =
        kind === 'alert' && notification.source === 'agent-task-complete' ? hint : undefined
      await tx.query(
        `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at, runnable_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, 0, 0, ?, ?)`,
        [
          batchId,
          host,
          registrationId,
          kind,
          JSON.stringify(receipt ? { ...notification, receipt } : notification),
          now,
          expiresAt,
          now,
          place === 'alone' ? now : null
        ]
      )
      if (place === 'undecided') {
        await seatHead(tx, registrationId, now)
      }
      await tx.query(
        'INSERT INTO push_event_recipients(event_id, registration_id, created_at, receipt_id) VALUES (?, ?, ?, ?)',
        [eventId, registrationId, now, receipt === 'request' ? batchId : null]
      )
      return {
        registrationId,
        status: 'queued',
        ...(receipt === 'request' && { receiptId: batchId })
      }
    })
  }

  async claim(canClaim?: () => boolean): Promise<QueuedPushDelivery | null> {
    return this.claims.transaction(async (tx) => {
      if (canClaim && !canClaim()) {
        return null
      }
      // Share the previous revision’s exclusive claim key so it snapshots after our leases commit; drop one release after all workers upgrade.
      if (!(await tx.tryLockSharedScope('push-worker-claim'))) {
        return null
      }
      const now = this.now()
      // SQLite already serializes the whole transaction.
      const lockRow = tx.dialect === 'postgres' ? ' FOR UPDATE SKIP LOCKED' : ''
      // Keep the busy-device check correlated so PostgreSQL uses the existing device index.
      const busyOffset = tx.dialect === 'postgres' ? ' OFFSET 0' : ''
      const skipped: string[] = []
      for (let attempt = 0; attempt < CLAIM_CANDIDATE_ATTEMPTS; attempt++) {
        const excluded = skipped.map(() => ' AND registration_id <> ?').join('')
        const [row] = await tx.query(
          `SELECT * FROM push_delivery_batches WHERE state = 'pending' AND lease_until <= ? AND expires_at > ? AND due_at <= ? AND due_at > ?${excluded}
          AND NOT EXISTS (SELECT 1 FROM push_delivery_batches busy WHERE busy.registration_id = push_delivery_batches.registration_id AND busy.state = 'pending' AND busy.lease_until > 0 AND busy.lease_until > ?${busyOffset})
          ORDER BY due_at, created_at, batch_id LIMIT 1${lockRow}`,
          [now, now, now, now - DELIVERY_TTL_MS, ...skipped, now]
        )
        if (!row) {
          return null
        }
        if (await this.ownsDeviceHead(tx, row, now)) {
          // Rows the previous revision queued carry no mark until they are claimed.
          if (row.runnable_at === null) {
            await seatHead(tx, String(row.registration_id), now)
          }
          return await this.lease(tx, row, now)
        }
        skipped.push(String(row.registration_id))
      }
      return null
    })
  }

  // Row locks alone allow leasing behind a skipped device head; device locking plus reread sees committed leases and uncommitted heads.
  private async ownsDeviceHead(tx: PushDatabase, row: SqlRow, now: number): Promise<boolean> {
    const registrationId = String(row.registration_id)
    if (!(await tx.tryLockScope(registrationLockKey(registrationId)))) {
      return false
    }
    const [device] = await tx.query(
      `SELECT (SELECT batch_id FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending' AND expires_at > ? AND due_at > ? ORDER BY due_at, created_at, batch_id LIMIT 1) AS head,
      EXISTS (SELECT 1 FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending' AND lease_until > 0 AND lease_until > ?) AS busy`,
      [registrationId, now, now - DELIVERY_TTL_MS, registrationId, now]
    )
    return device?.head === row.batch_id && !Number(device?.busy)
  }

  private async lease(
    tx: PushDatabase,
    row: SqlRow,
    now: number
  ): Promise<QueuedPushDelivery | null> {
    const notification = parsePushDeliveryPayload(String(row.payload_json))
    if (await isDismissedAlert(tx, String(row.host_fingerprint), notification)) {
      await tx.query('DELETE FROM push_delivery_batches WHERE batch_id = ?', [row.batch_id])
      await seatHead(tx, String(row.registration_id), now)
      return null
    }
    const lease = randomUUID()
    await tx.query(
      'UPDATE push_delivery_batches SET lease_token = ?, lease_until = ?, attempts = attempts + 1 WHERE batch_id = ?',
      [lease, now + DELIVERY_LEASE_MS, row.batch_id]
    )
    return this.delivery(row, lease, notification)
  }

  private delivery(row: SqlRow, lease: string, notification: PushNotification): QueuedPushDelivery {
    return {
      id: String(row.batch_id),
      registrationId: String(row.registration_id),
      hostFingerprint: String(row.host_fingerprint),
      notification,
      expiresAt: Number(row.expires_at),
      lease,
      attempts: Number(row.attempts) + 1
    }
  }

  // Ungated: a keyed one-row write must not queue behind claims, or a lease can lapse mid-send.
  async renew(delivery: QueuedPushDelivery): Promise<void> {
    await this.database.query(
      "UPDATE push_delivery_batches SET lease_until = ? WHERE batch_id = ? AND lease_token = ? AND state = 'pending'",
      [this.now() + DELIVERY_LEASE_MS, delivery.id, delivery.lease]
    )
  }

  async covers(id: string, recipient: string, sound?: boolean): Promise<boolean> {
    const [row] = await this.background.query(
      `SELECT b.state FROM push_delivery_batches b
       JOIN push_devices d ON d.registration_id = b.registration_id AND d.host_fingerprint = b.host_fingerprint
       WHERE b.batch_id = ? AND b.expires_at > ? AND b.payload_json = ? AND d.dead_at IS NULL`,
      [id, this.now(), JSON.stringify(recipient)]
    )
    return row?.state === 'sent' || (sound === false && row?.state === 'sent_silent')
  }

  async finish(
    delivery: QueuedPushDelivery,
    retryAfterMs?: number,
    recipient?: string
  ): Promise<void> {
    const now = this.now()
    const retryAt = retryAfterMs === undefined ? Infinity : now + Math.max(1000, retryAfterMs)
    await this.background.transaction(async (tx) => {
      await lockRegistration(tx, delivery.registrationId)
      const owned = "WHERE batch_id = ? AND lease_token = ? AND state = 'pending'"
      const lease = [delivery.id, delivery.lease]
      let result: SqlRow | undefined
      if (recipient && delivery.expiresAt > now) {
        // Keep only a per-batch recipient hash in place of the payload until the original alert expires.
        ;[result] = await tx.query(
          `UPDATE push_delivery_batches SET state = ?, payload_json = ?, lease_until = 0, lease_token = NULL ${owned}`,
          [
            delivery.notification.sound === false ? 'sent_silent' : 'sent',
            JSON.stringify(recipient),
            ...lease
          ]
        )
      } else if (retryAt >= delivery.expiresAt) {
        ;[result] = await tx.query(`DELETE FROM push_delivery_batches ${owned}`, lease)
      } else {
        ;[result] = await tx.query(
          `UPDATE push_delivery_batches SET payload_json = ?, due_at = ?, lease_until = 0, lease_token = NULL ${owned}`,
          [JSON.stringify(delivery.notification), retryAt, ...lease]
        )
      }
      // A lost lease changed nothing, and the row's new owner looks after the mark.
      if (Number(result?.changes ?? 0) > 0) {
        await seatHead(tx, delivery.registrationId, now)
      }
    })
  }

  async pendingCount(registrationId: string): Promise<number> {
    const [row] = await this.database.query(
      "SELECT COUNT(*) AS total FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending'",
      [registrationId]
    )
    return Number(row?.total ?? 0)
  }

  // Bounded per call and per statement, so it drains any backlog on its own without holding locks.
  async prune(): Promise<PushPruneSweep> {
    const now = this.now()
    const heads = await reapExpiredHeads(this.background, now)
    // Also clears terminal rows older revisions kept, since each carries a past expires_at.
    let { deleted, saturated } = await this.deleteInBatches(
      'push_delivery_batches',
      'batch_id',
      'expires_at <= ? AND lease_until <= ? AND runnable_at IS NULL',
      [now, now]
    )
    deleted += heads.deleted
    saturated ||= heads.saturated
    // A day, not the 15-minute quota window: a host replaying an event after that must stay deduped.
    for (const [table, key] of [
      ['push_dismissed_events', 'host_fingerprint, notification_epoch, notification_id'],
      ['push_event_recipients', 'event_id, registration_id'],
      ['push_events', 'event_id']
    ] as const) {
      const sweep = await this.deleteInBatches(
        table,
        key,
        'created_at < ?',
        [now - RETENTION_MS],
        'created_at'
      )
      deleted += sweep.deleted
      saturated ||= sweep.saturated
    }
    return { deleted, saturated }
  }

  private async deleteInBatches(
    table: string,
    key: string,
    where: string,
    params: unknown[],
    orderBy?: 'created_at'
  ): Promise<PushPruneSweep> {
    const lockRows = this.background.dialect === 'postgres' ? ' FOR UPDATE SKIP LOCKED' : ''
    const order = orderBy ? ` ORDER BY ${orderBy}` : ''
    let total = 0
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
      const [result] = await this.background.query(
        `DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE ${where}${order} LIMIT ${PRUNE_BATCH_ROWS}${lockRows})`,
        params
      )
      const changes = Number(result?.changes ?? 0)
      total += changes
      // A short batch drained the predicate; only a full last batch leaves rows behind.
      if (changes < PRUNE_BATCH_ROWS) {
        return { deleted: total, saturated: false }
      }
    }
    return { deleted: total, saturated: true }
  }
}
