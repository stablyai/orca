import { acceptNotification, type AcceptResult } from './push-queue-accept.js'
import { lockRegistration, reapExpiredHeads, seatHead } from './push-queue-heads.js'
import { DELIVERY_LEASE_MS, PushQueueClaims, type QueuedPushDelivery } from './push-queue-claim.js'
import { PushQueueRepair } from './push-queue-repair.js'
import type { PushNotification } from '@orca-cloud/push-contract'
import type { PushDatabase } from './push-database.js'
import { limitPushDatabaseConcurrency } from './push-background-database.js'
import { HostTurns } from './host-turns.js'

export { DELIVERY_LEASE_MS, type QueuedPushDelivery }

const RETENTION_MS = 24 * 60 * 60_000
export const PRUNE_BATCH_ROWS = 2_000
export const PRUNE_MAX_BATCHES = 50
// `saturated` means the batch budget ran out with rows still matching, so a backlog remains.
export type PushPruneSweep = { deleted: number; saturated: boolean }

export class DurablePushStore {
  private readonly claims: PushDatabase
  private readonly hostTurns = new HostTurns()
  private readonly queue = new PushQueueClaims()
  private readonly repair: PushQueueRepair

  constructor(
    private readonly database: PushDatabase,
    private readonly now = Date.now,
    // Claim, finish and prune traffic; accept() and renew() stay on the request-path database.
    private readonly background = database
  ) {
    this.repair = new PushQueueRepair(background)
    // Wait outside the background pool so competing claims leave room for lease completion.
    this.claims = limitPushDatabaseConcurrency(background, 3)
  }

  accept(
    host: string,
    registrationId: string,
    notification: PushNotification
  ): Promise<AcceptResult> {
    return this.hostTurns.run(host, () => {
      const now = this.now()
      return this.database.transaction((tx) =>
        acceptNotification(tx, { host, registrationId, notification, now })
      )
    })
  }

  async claim(canClaim?: () => boolean): Promise<QueuedPushDelivery | null> {
    return this.claims.transaction(async (tx) => {
      if (canClaim && !canClaim()) return null
      return await this.queue.claim(tx, this.now())
    })
  }

  // Ungated: a keyed one-row write must not queue behind claims, or a lease can lapse mid-send.
  async renew(delivery: QueuedPushDelivery): Promise<void> {
    await this.database.query(
      "UPDATE push_delivery_batches SET lease_until = ? WHERE batch_id = ? AND lease_token = ? AND state = 'pending'",
      [this.now() + DELIVERY_LEASE_MS, delivery.id, delivery.lease]
    )
  }

  // A finished batch is deleted: accept() dedups on push_event_recipients, never on this row.
  async finish(delivery: QueuedPushDelivery, retryAfterMs?: number): Promise<void> {
    const now = this.now()
    const retryAt = retryAfterMs === undefined ? Infinity : now + Math.max(1000, retryAfterMs)
    await this.background.transaction(async (tx) => {
      await lockRegistration(tx, delivery.registrationId)
      const [result] =
        retryAt >= delivery.expiresAt
          ? await tx.query(
              "DELETE FROM push_delivery_batches WHERE batch_id = ? AND lease_token = ? AND state = 'pending'",
              [delivery.id, delivery.lease]
            )
          : await tx.query(
              `UPDATE push_delivery_batches SET payload_json = ?, due_at = ?, lease_until = 0, lease_token = NULL
              WHERE batch_id = ? AND lease_token = ? AND state = 'pending'`,
              [JSON.stringify(delivery.notification), retryAt, delivery.id, delivery.lease]
            )
      // A lost lease changed nothing, and the row's new owner looks after the mark.
      if (Number(result?.changes ?? 0) > 0) await seatHead(tx, delivery.registrationId, now)
    })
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
      if (changes < PRUNE_BATCH_ROWS) return { deleted: total, saturated: false }
    }
    return { deleted: total, saturated: true }
  }
}
