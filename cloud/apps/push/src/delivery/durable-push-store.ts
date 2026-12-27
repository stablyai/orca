import { randomUUID } from 'node:crypto'
import { AlertIdKey } from './alert-id-key.js'
import type { AlertTextMemory } from './alert-text-memory.js'
import { savedPayload } from './push-delivery-payload.js'
import { acceptNotification } from './push-queue-accept.js'
import { lockRegistration, reapExpiredHeads, seatHead } from './push-queue-heads.js'
import { DELIVERY_LEASE_MS, PushQueueClaims, type QueuedPushDelivery } from './push-queue-claim.js'
import { PushQueueRepair } from './push-queue-repair.js'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'
import { limitPushDatabaseConcurrency } from '../database/push-background-database.js'

export { DELIVERY_LEASE_MS, type QueuedPushDelivery }

const RETENTION_MS = 24 * 60 * 60_000
export const PRUNE_BATCH_ROWS = 2_000
export const PRUNE_MAX_BATCHES = 50
// `saturated` means the batch budget ran out with rows still matching, so a backlog remains.
export type PushPruneSweep = { deleted: number; saturated: boolean }

export class DurablePushStore {
  private readonly claims: PushDatabase
  private readonly queue: PushQueueClaims
  private readonly repair: PushQueueRepair

  constructor(
    private readonly database: PushDatabase,
    private readonly now = Date.now,
    // Claim, finish and prune traffic; accept() and renew() stay on the request-path database.
    private readonly background = database,
    // Without one, every alert goes out with the general text.
    private readonly texts?: AlertTextMemory,
    private readonly ids = new AlertIdKey()
  ) {
    this.queue = new PushQueueClaims(ids, texts)
    this.repair = new PushQueueRepair(background)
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
    const batchId = randomUUID()
    const { ids, texts } = this
    const input = { batchId, host, registrationId, notification, hint, now, ids, texts }
    try {
      return await this.database.transaction((tx) => acceptNotification(tx, input))
    } catch (error) {
      this.texts?.forget(batchId)
      throw error
    }
  }

  async claim(canClaim?: () => boolean): Promise<QueuedPushDelivery | null> {
    return this.claims.transaction(async (tx) => {
      if (canClaim && !canClaim()) {
        return null
      }
      return await this.queue.claim(tx, this.now())
    })
  }

  holdsDueText(): boolean {
    return this.texts?.hasDue(this.now()) ?? false
  }

  // For shutdown: from here on every instance may send what this one leaves.
  async releaseTexts(): Promise<void> {
    if (this.texts) {
      this.texts.close()
      await this.background.query(
        "UPDATE push_delivery_batches SET lease_token = NULL WHERE lease_token = ? AND state = 'pending'",
        [this.texts.holder]
      )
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
    const over = Boolean(recipient) || retryAt >= delivery.expiresAt
    const holder = (!over && this.texts?.waitUntil(delivery.id, retryAt)) || null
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
          `UPDATE push_delivery_batches SET payload_json = ?, due_at = ?, lease_until = 0, lease_token = ? ${owned}`,
          [
            JSON.stringify(savedPayload(delivery.notification, delivery.collapseId, this.ids)),
            retryAt,
            holder,
            ...lease
          ]
        )
      }
      // A lost lease changed nothing, and the row's new owner looks after the mark.
      if (Number(result?.changes ?? 0) > 0) {
        await seatHead(tx, delivery.registrationId, now)
      }
    })
    if (over) {
      this.texts?.forget(delivery.id)
    }
  }

  async pendingCount(registrationId: string): Promise<number> {
    const [row] = await this.database.query(
      "SELECT COUNT(*) AS total FROM push_delivery_batches WHERE registration_id = ? AND state = 'pending'",
      [registrationId]
    )
    return Number(row?.total ?? 0)
  }

  async repairHeads(): Promise<PushPruneSweep> {
    return await this.repair.run(this.now())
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
