import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  FLEET_EVENT_KINDS,
  type FleetEvent,
  type FleetEventInput,
  type FleetEventKind
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** The fleet's recent history for the dashboard: append-only, trimmed by age and count. */
export const FLEET_EVENT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS fleet_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  kind             TEXT NOT NULL,
  environment_id   TEXT,
  pool             TEXT,
  dispatch_id      TEXT,
  -- Names, turn and reason (JSON); never paths, tokens or prompt text.
  details          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_fleet_events_env ON fleet_events(environment_id, id);
`

export const FLEET_EVENT_KEEP_DAYS = 7
export const FLEET_EVENT_KEEP_ROWS = 2000
/** Trimming runs on one insert in this many, not on every write. */
const TRIM_EVERY = 50
const REASON_MAX = 240

const Row = lazyZodSchema(() =>
  z.object({
    id: z.number(),
    at: z.string(),
    kind: z.string(),
    environment_id: z.string().nullable(),
    pool: z.string().nullable(),
    dispatch_id: z.string().nullable(),
    details: z.string()
  })
)

const Details = lazyZodSchema(() =>
  z.object({
    name: z.string().nullable().optional(),
    fromName: z.string().nullable().optional(),
    fromDispatchId: z.string().nullable().optional(),
    toName: z.string().nullable().optional(),
    turn: z.number().nullable().optional(),
    reason: z.string().nullable().optional(),
    fencedWorkers: z.number().int().nonnegative().optional()
  })
)

const KINDS = new Set<string>(FLEET_EVENT_KINDS)

function isKind(kind: string): kind is FleetEventKind {
  return KINDS.has(kind)
}

/** A reason short enough for a phone row, without the refusal's trailing boilerplate. */
export function fleetReason(text: string | null | undefined): string | null {
  if (!text) {
    return null
  }
  const plain = text.replace(/\s*No effects were applied\.?\s*$/, '').trim()
  return plain.length > REASON_MAX ? `${plain.slice(0, REASON_MAX - 1)}…` : plain
}

let insertsSinceTrim = 0

/** Records one event; null only if the stored row could not be read back. */
export function insertFleetEvent(db: OrchestrationDb, event: FleetEventInput): FleetEvent | null {
  const details = {
    name: event.name,
    ...(event.fromName !== undefined ? { fromName: event.fromName } : {}),
    ...(event.fromDispatchId !== undefined ? { fromDispatchId: event.fromDispatchId } : {}),
    ...(event.toName !== undefined ? { toName: event.toName } : {}),
    ...(event.turn !== undefined ? { turn: event.turn } : {}),
    ...(event.reason !== undefined ? { reason: fleetReason(event.reason) } : {}),
    ...(event.fencedWorkers !== undefined ? { fencedWorkers: event.fencedWorkers } : {})
  }
  const row = db.db
    .prepare(
      `INSERT INTO fleet_events (kind, environment_id, pool, dispatch_id, details)
       VALUES (?, ?, ?, ?, ?) RETURNING *`
    )
    .get(event.kind, event.environmentId, event.pool, event.dispatchId, JSON.stringify(details))
  insertsSinceTrim += 1
  if (insertsSinceTrim >= TRIM_EVERY) {
    insertsSinceTrim = 0
    trimFleetEvents(db)
  }
  return toEvent(row)
}

/** Drops events older than the keep window and all but the newest keep-rows. */
export function trimFleetEvents(db: OrchestrationDb): void {
  db.db
    .prepare(
      `DELETE FROM fleet_events
       WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
          OR id <= (SELECT id FROM fleet_events ORDER BY id DESC LIMIT 1 OFFSET ?)`
    )
    .run(`-${FLEET_EVENT_KEEP_DAYS} days`, FLEET_EVENT_KEEP_ROWS)
}

/** Newest first; `before` pages back from an id; `environmentId` narrows to one host. */
export function listFleetEvents(
  db: OrchestrationDb,
  options: { limit: number; before?: number; after?: number; environmentId?: string }
): FleetEvent[] {
  const where: string[] = []
  const args: (string | number)[] = []
  if (options.before !== undefined) {
    where.push('id < ?')
    args.push(options.before)
  }
  if (options.after !== undefined) {
    where.push('id > ?')
    args.push(options.after)
  }
  if (options.environmentId !== undefined) {
    where.push('environment_id = ?')
    args.push(options.environmentId)
  }
  const rows = db.db
    .prepare(
      `SELECT * FROM fleet_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY id DESC LIMIT ?`
    )
    .all(...args, options.limit)
  return rows.flatMap((row) => toEvent(row) ?? [])
}

function toEvent(value: unknown): FleetEvent | null {
  const read = Row.safeParse(value)
  if (!read.success) {
    return null
  }
  const row = read.data
  const kind = row.kind
  if (!isKind(kind)) {
    return null
  }
  let parsed: unknown = {}
  try {
    parsed = JSON.parse(row.details)
  } catch {
    parsed = {}
  }
  const details = Details.safeParse(parsed)
  const d = details.success ? details.data : {}
  return {
    id: row.id,
    at: row.at,
    kind,
    environmentId: row.environment_id,
    name: d.name ?? null,
    pool: row.pool,
    dispatchId: row.dispatch_id,
    ...(d.fromName !== undefined ? { fromName: d.fromName } : {}),
    ...(d.fromDispatchId !== undefined ? { fromDispatchId: d.fromDispatchId } : {}),
    ...(d.toName !== undefined ? { toName: d.toName } : {}),
    ...(d.turn !== undefined ? { turn: d.turn } : {}),
    ...(d.reason !== undefined ? { reason: d.reason } : {}),
    ...(d.fencedWorkers !== undefined ? { fencedWorkers: d.fencedWorkers } : {})
  }
}

/** The name a removed host had, kept by its host_removed event after its pairing and lease went. */
export function removedHostName(db: OrchestrationDb, environmentId: string): string | null {
  const row = db.db
    .prepare(
      `SELECT json_extract(details, '$.name') AS name FROM fleet_events
       WHERE kind = 'host_removed' AND environment_id = ? AND json_valid(details)
       ORDER BY id DESC LIMIT 1`
    )
    .get(environmentId)
  return typeof row?.name === 'string' && row.name ? row.name : null
}

/** Names the pool's hosts had when the owner removed them (their pods' disks are not handed on). */
export function ownerRemovedHostNames(db: OrchestrationDb, pool: string): string[] {
  return db.db
    .prepare(
      `SELECT json_extract(details, '$.name') AS name FROM fleet_events
       WHERE kind = 'host_removed' AND pool = ? AND json_valid(details)
         AND json_extract(details, '$.reason') = 'owner'`
    )
    .all(pool)
    .flatMap((row) => (typeof row.name === 'string' && row.name ? [row.name] : []))
}
