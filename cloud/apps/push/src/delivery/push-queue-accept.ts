import { createHash } from 'node:crypto'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import type {
  CloudDatabase as PushDatabase,
  SqlRow
} from '@orca-cloud/cloud-database/cloud-database'
import { withoutText, type AlertTextMemory } from './alert-text-memory.js'
import { reconcileQueuedDismissal } from './push-queued-dismissal.js'
import {
  PLACE_COLUMNS,
  placeForNewRow,
  placeFrom,
  placeParams,
  registrationLockKey,
  seatHead,
  type QueuePlace
} from './push-queue-heads.js'

type Queued = {
  batchId: string
  host: string
  registrationId: string
  notification: PushNotification
  hint?: string
  now: number
  texts?: AlertTextMemory | undefined
}

// A host's saves run one at a time, so each round trip here delays every send behind it in a burst.
// Reads that one lock protects therefore share a statement, and so do the inserts.
export async function acceptNotification(tx: PushDatabase, input: Queued): Promise<PushSendResult> {
  const { batchId, host, registrationId, notification, hint, now } = input
  const kind = notification.kind ?? 'alert'
  const identity = [host, kind, notification.notificationEpoch, notification.notificationSeq]
  const recipientEventId = sha256(identity)
  // Not the ID the previous revision uses: it hashes the text too, and would refuse this event's next
  // phone over the different fingerprint. Recipients keep the shared ID, so no phone is alerted twice.
  const eventId = sha256(['without-text', ...identity])
  const { sound: _sound, kind: _kind, title: _title, body: _body, ...content } = notification
  const fingerprint = sha256({ kind, ...content })
  await tx.lockQuotaScope(`push-events:${host}`)
  const newExpiry = Math.min(
    notification.expiresAt ?? Infinity,
    now + PUSH_LIMITS.notificationTtlSeconds * 1000
  )
  const saved = await readEvent(tx, input, {
    kind,
    eventId,
    recipientEventId,
    fingerprint,
    newExpiry
  })
  const isNew = saved?.fingerprint == null
  const expiresAt = isNew ? newExpiry : Number(saved.expires_at)
  const refusal = refusalOf(saved, { isNew, fingerprint, expiresAt, now })
  if (refusal) {
    return { registrationId, status: refusal }
  }
  const event = isNew ? [eventId, host, kind, fingerprint, now, expiresAt] : null
  if (Number(saved?.received)) {
    // Cleanup can drop an event before its last recipient; a replay restores it.
    if (event) {
      await tx.query(INSERT_EVENT, event)
    }
    const receiptId = hint === 'request' ? saved?.receipt_id : null
    return {
      registrationId,
      status: 'queued',
      ...(typeof receiptId === 'string' && { receiptId })
    }
  }

  const place = await placeUnlessDismissed(tx, input)
  if (place === 'dismissed') {
    if (event) {
      await tx.query(INSERT_EVENT, event)
    }
    return { registrationId, status: 'queued' }
  }
  const receipt =
    kind === 'alert' && notification.source === 'agent-task-complete' ? hint : undefined
  const receiptId = receipt === 'request' ? batchId : null
  const batch = batchRow(input, { kind, receipt, expiresAt, place })
  await insertTogether(tx, [
    ...(event ? [{ sql: INSERT_EVENT, params: event }] : []),
    { sql: INSERT_RECIPIENT, params: [recipientEventId, registrationId, now, receiptId] },
    { sql: INSERT_BATCH, params: batch }
  ])
  if (place === 'undecided') {
    await seatHead(tx, registrationId, now)
  }
  return { registrationId, status: 'queued', ...(receiptId && { receiptId }) }
}

/** Why a send is refused. An event the host already sent must match it; only new ones count against its quota. */
function refusalOf(
  saved: SqlRow | undefined,
  event: { isNew: boolean; fingerprint: string; expiresAt: number; now: number }
): 'error' | 'rate_limited' | null {
  const { isNew, fingerprint, expiresAt, now } = event
  if (!isNew && saved?.fingerprint !== fingerprint) {
    return 'error'
  }
  if (expiresAt <= now) {
    return 'error'
  }
  const isOverQuota =
    isNew &&
    !Number(saved?.received) &&
    Number(saved?.total ?? 0) >= PUSH_LIMITS.hostEventsPerWindow
  return isOverQuota ? 'rate_limited' : null
}

/** The values of `INSERT_BATCH`. The alert's text goes to memory only, never into the row. */
function batchRow(
  { batchId, host, registrationId, notification, now, texts }: Queued,
  row: { kind: string; receipt: string | undefined; expiresAt: number; place: QueuePlace }
): unknown[] {
  const { kind, receipt, expiresAt, place } = row
  const stored = withoutText(notification)
  return [
    batchId,
    host,
    registrationId,
    kind,
    JSON.stringify(receipt ? { ...stored, receipt } : stored),
    now,
    expiresAt,
    texts?.hold(batchId, notification, expiresAt, now) ?? null,
    now,
    place === 'alone' ? now : null
  ]
}

const INSERT_EVENT =
  'INSERT INTO push_events(event_id, host_fingerprint, kind, fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
const INSERT_RECIPIENT =
  'INSERT INTO push_event_recipients(event_id, registration_id, created_at, receipt_id) VALUES (?, ?, ?, ?)'
const INSERT_BATCH = `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_token, lease_until, attempts, created_at, runnable_at)
  VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, 0, 0, ?, ?)`

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// The host lock, taken in an earlier statement, covers all of these rows. This also takes the
// registration lock, for the statements after it: its own snapshot is older than the wait. A send
// that will be refused, or that this phone already has, skips the lock and never waits for a phone.
async function readEvent(
  tx: PushDatabase,
  { host, registrationId, now }: Queued,
  event: {
    kind: string
    eventId: string
    recipientEventId: string
    fingerprint: string
    newExpiry: number
  }
): Promise<SqlRow | undefined> {
  const lock =
    tx.dialect === 'postgres'
      ? `pg_advisory_xact_lock(hashtext('${registrationLockKey('')}' || ?::text))`
      : '?'
  const [row] = await tx.query(
    `WITH saved AS MATERIALIZED (
      SELECT (SELECT fingerprint FROM push_events WHERE event_id = ?) AS fingerprint,
        (SELECT expires_at FROM push_events WHERE event_id = ?) AS expires_at,
        (SELECT COUNT(*) FROM push_events WHERE host_fingerprint = ? AND kind = ? AND created_at > ?) AS total
    )
    SELECT saved.fingerprint, saved.expires_at, saved.total,
      received.event_id IS NOT NULL AS received, received.receipt_id,
      CASE WHEN received.event_id IS NULL AND COALESCE(saved.expires_at, ?) > ?
        AND ((saved.fingerprint IS NULL AND saved.total < ?) OR saved.fingerprint = ?)
        THEN ${lock} END AS locked
    FROM saved
    LEFT JOIN push_event_recipients received ON received.event_id = ? AND received.registration_id = ?`,
    [
      event.eventId,
      event.eventId,
      host,
      event.kind,
      now - PUSH_LIMITS.eventQuotaWindowMs,
      event.newExpiry,
      now,
      PUSH_LIMITS.hostEventsPerWindow,
      event.fingerprint,
      registrationId,
      event.recipientEventId,
      registrationId
    ]
  )
  return row
}

async function placeUnlessDismissed(
  tx: PushDatabase,
  { host, registrationId, notification, now }: Queued
): Promise<QueuePlace | 'dismissed'> {
  if (notification.kind === 'dismiss') {
    await reconcileQueuedDismissal(tx, host, registrationId, notification, now)
    return await placeForNewRow(tx, registrationId, now)
  }
  const [row] = await tx.query(
    `SELECT ${PLACE_COLUMNS},
      (SELECT notification_seq FROM push_dismissed_events WHERE host_fingerprint = ? AND notification_epoch = ? AND notification_id = ?) AS dismissed_seq`,
    [
      ...placeParams(registrationId, now),
      host,
      notification.notificationEpoch,
      notification.notificationId ?? null
    ]
  )
  return Number(row?.dismissed_seq ?? -1) >= notification.notificationSeq
    ? 'dismissed'
    : placeFrom(row)
}

async function insertTogether(
  tx: PushDatabase,
  inserts: { sql: string; params: unknown[] }[]
): Promise<void> {
  if (tx.dialect !== 'postgres') {
    for (const { sql, params } of inserts) {
      await tx.query(sql, params)
    }
    return
  }
  const last = inserts.at(-1)!
  const others = inserts.slice(0, -1).map(({ sql }, index) => `insert_${index} AS (${sql})`)
  await tx.query(
    `WITH ${others.join(', ')} ${last.sql}`,
    inserts.flatMap(({ params }) => params)
  )
}
