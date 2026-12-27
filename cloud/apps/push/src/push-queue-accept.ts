import { createHash, randomUUID } from 'node:crypto'
import { PUSH_LIMITS, type PushNotification } from '@orca-cloud/push-contract'
import type { PushDatabase, SqlRow } from './push-database.js'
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

export type AcceptResult = 'queued' | 'rate_limited' | 'error'
type Queued = { host: string; registrationId: string; notification: PushNotification; now: number }

// A host's saves run one at a time, so each round trip here delays every send behind it in a burst.
// Reads that one lock protects therefore share a statement, and so do the inserts.
export async function acceptNotification(tx: PushDatabase, input: Queued): Promise<AcceptResult> {
  const { host, registrationId, notification, now } = input
  const kind = notification.kind ?? 'alert'
  const eventId = sha256([
    host,
    kind,
    notification.notificationEpoch,
    notification.notificationSeq
  ])
  const { sound: _sound, kind: _kind, ...content } = notification
  const fingerprint = sha256({ kind, ...content })
  await tx.lockQuotaScope(`push-events:${host}`)
  const saved = await readEvent(tx, input, kind, eventId)
  const isNew = saved?.fingerprint == null
  if (!isNew && saved.fingerprint !== fingerprint) return 'error'
  const expiresAt = isNew
    ? Math.min(notification.expiresAt ?? Infinity, now + PUSH_LIMITS.notificationTtlSeconds * 1000)
    : Number(saved.expires_at)
  if (expiresAt <= now) return 'error'
  if (isNew && Number(saved?.total ?? 0) >= PUSH_LIMITS.hostEventsPerWindow) return 'rate_limited'
  if (Number(saved?.received)) return 'queued'

  const event = isNew ? [eventId, host, kind, fingerprint, now, expiresAt] : null
  const place = await placeUnlessDismissed(tx, input)
  if (place === 'dismissed') {
    if (event) await tx.query(INSERT_EVENT, event)
    return 'queued'
  }
  const batch = [
    randomUUID(),
    host,
    registrationId,
    kind,
    JSON.stringify(notification),
    now,
    expiresAt,
    now,
    place === 'alone' ? now : null
  ]
  await insertTogether(tx, [
    ...(event ? [{ sql: INSERT_EVENT, params: event }] : []),
    { sql: INSERT_RECIPIENT, params: [eventId, registrationId, now] },
    { sql: INSERT_BATCH, params: batch }
  ])
  if (place === 'undecided') await seatHead(tx, registrationId, now)
  return 'queued'
}

const INSERT_EVENT =
  'INSERT INTO push_events(event_id, host_fingerprint, kind, fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
const INSERT_RECIPIENT =
  'INSERT INTO push_event_recipients(event_id, registration_id, created_at) VALUES (?, ?, ?)'
const INSERT_BATCH = `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at, runnable_at)
  VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, 0, 0, ?, ?)`

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// The host lock, taken in an earlier statement, covers all of these rows. This also takes the
// registration lock, for the statements after it: its own snapshot is older than the wait.
async function readEvent(
  tx: PushDatabase,
  { host, registrationId, now }: Queued,
  kind: string,
  eventId: string
): Promise<SqlRow | undefined> {
  const lock =
    tx.dialect === 'postgres'
      ? `pg_advisory_xact_lock(hashtext('${registrationLockKey('')}' || ?::text))`
      : '?'
  const [row] = await tx.query(
    `SELECT ${lock} AS locked,
      (SELECT fingerprint FROM push_events WHERE event_id = ?) AS fingerprint,
      (SELECT expires_at FROM push_events WHERE event_id = ?) AS expires_at,
      (SELECT COUNT(*) FROM push_events WHERE host_fingerprint = ? AND kind = ? AND created_at > ?) AS total,
      EXISTS (SELECT 1 FROM push_event_recipients WHERE event_id = ? AND registration_id = ?) AS received`,
    [
      registrationId,
      eventId,
      eventId,
      host,
      kind,
      now - PUSH_LIMITS.eventQuotaWindowMs,
      eventId,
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
    for (const { sql, params } of inserts) await tx.query(sql, params)
    return
  }
  const last = inserts.at(-1)!
  const others = inserts.slice(0, -1).map(({ sql }, index) => `insert_${index} AS (${sql})`)
  await tx.query(
    `WITH ${others.join(', ')} ${last.sql}`,
    inserts.flatMap(({ params }) => params)
  )
}
