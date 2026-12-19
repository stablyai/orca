import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { notePoolMemberChange } from './host-pool-member-observers'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  POOL_MEMBER_STATES,
  type HostPool,
  type PoolMember,
  type PoolMemberState
} from '../../../../../shared/orchestration/hosts/host-pool-contract'
import {
  HOST_TRUST_TIERS,
  MAX_MEMBER_WORKERS,
  WORK_WEIGHTS,
  type WorkWeight
} from '../../../../../shared/orchestration/hosts/host-registry-contract'

/** Elastic pools and their members; a member's state is the step it is in, so a restart in the
 *  middle of one can finish it (create is idempotent per instance ID). */
export const HOST_POOL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_pools (
  name        TEXT PRIMARY KEY,
  config      TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS host_pool_members (
  instance_id     TEXT PRIMARY KEY,
  pool            TEXT NOT NULL,
  environment_id  TEXT,
  state           TEXT NOT NULL CHECK(state IN
    ('creating', 'ready', 'suspending', 'suspended', 'resuming', 'destroying', 'failed')),
  recipe_result   TEXT,
  idle_since      TEXT,
  last_error      TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_host_pool_members_pool ON host_pool_members(pool, state);
-- The size class each member was made as (its recipe for every later step).
CREATE TABLE IF NOT EXISTS host_pool_member_sizes (
  instance_id     TEXT PRIMARY KEY,
  size_class      TEXT NOT NULL CHECK(size_class IN ('light', 'heavy'))
);
`

const PoolConfig = lazyZodSchema(() =>
  z.object({
    repoPath: z.string().min(1),
    recipeId: z.string().min(1),
    maxMembers: z.number().int().min(1).max(64),
    memberMaxWorkers: z.number().int().min(1).max(16),
    /** The owner's per-member limit, null for none; absent in configs saved before limits were
     *  opt-in, whose memberMaxWorkers older builds still read. */
    memberWorkerLimit: z.number().int().min(1).max(MAX_MEMBER_WORKERS).nullable().optional(),
    idleSuspendSeconds: z.number().int().min(0).max(86_400),
    accepts: z.array(z.enum(WORK_WEIGHTS)).min(1),
    labels: z.record(z.string(), z.string()),
    trust: z.enum(HOST_TRUST_TIERS).default('none'),
    recipeFingerprint: z.string().default(''),
    sizes: z
      .record(
        z.enum(WORK_WEIGHTS),
        z.object({
          recipeId: z.string().min(1),
          recipeFingerprint: z.string(),
          cpu: z.number().positive(),
          memoryMib: z.number().int().positive(),
          ephemeralMib: z.number().int().nonnegative()
        })
      )
      .optional(),
    budget: z
      .object({
        cpu: z.number().positive().nullable(),
        memoryMib: z.number().int().positive().nullable(),
        ephemeralMib: z.number().int().positive().nullable(),
        maxPods: z.number().int().positive().nullable()
      })
      .optional()
  })
)

function text(row: Record<string, unknown>, key: string): string | null {
  const value = row[key]
  return typeof value === 'string' ? value : null
}

/**
 * A config saved before limits were opt-in holds 1 whether the owner chose it or it was the default
 * (the two were stored alike); 1 is read as the default, so no limit. Any other number was set.
 */
function memberLimitOf(limit: number | null | undefined, legacy: number): number | null {
  if (limit !== undefined) {
    return limit
  }
  return legacy === 1 ? null : legacy
}

function poolOf(row: Record<string, unknown>): HostPool | null {
  const name = text(row, 'name')
  if (!name) {
    return null
  }
  try {
    const parsed = PoolConfig.safeParse(JSON.parse(text(row, 'config') ?? 'null'))
    if (!parsed.success) {
      return null
    }
    const { memberWorkerLimit, memberMaxWorkers, ...config } = parsed.data
    return { name, ...config, memberMaxWorkers: memberLimitOf(memberWorkerLimit, memberMaxWorkers) }
  } catch {
    return null
  }
}

export type StoredPoolMember = PoolMember & { recipeResult: unknown }

function memberOf(row: Record<string, unknown> | undefined): StoredPoolMember | null {
  if (!row) {
    return null
  }
  let recipeResult: unknown = null
  try {
    recipeResult = JSON.parse(text(row, 'recipe_result') ?? 'null')
  } catch {
    recipeResult = null
  }
  return {
    instanceId: text(row, 'instance_id') ?? '',
    pool: text(row, 'pool') ?? '',
    sizeClass: WORK_WEIGHTS.find((w) => w === row.size_class) ?? null,
    environmentId: text(row, 'environment_id'),
    state: POOL_MEMBER_STATES.find((s) => s === row.state) ?? 'failed',
    idleSince: text(row, 'idle_since'),
    lastError: text(row, 'last_error'),
    updatedAt: text(row, 'updated_at') ?? '',
    recipeResult
  }
}

export function listHostPools(db: OrchestrationDb): HostPool[] {
  return db.db
    .prepare('SELECT * FROM host_pools ORDER BY name')
    .all()
    .flatMap((row) => poolOf(row) ?? [])
}

export function getHostPool(db: OrchestrationDb, name: string): HostPool | null {
  const row = db.db.prepare('SELECT * FROM host_pools WHERE name = ?').get(name)
  return row ? poolOf(row) : null
}

/** Saves once, with the limit as it reads now, each pool whose config predates opt-in limits; the
 *  pools it saved. */
export function pinLegacyPoolLimits(db: OrchestrationDb): HostPool[] {
  return db.db
    .prepare('SELECT * FROM host_pools ORDER BY name')
    .all()
    .flatMap((row) => {
      const pool = poolOf(row)
      if (!pool || 'memberWorkerLimit' in JSON.parse(text(row, 'config') ?? '{}')) {
        return []
      }
      writeHostPool(db, pool)
      return [pool]
    })
}

export function writeHostPool(db: OrchestrationDb, pool: HostPool): void {
  const { name, memberMaxWorkers, ...rest } = pool
  // Older builds read memberMaxWorkers alone, as 1 to 16: they have no unlimited.
  const config = {
    ...rest,
    memberWorkerLimit: memberMaxWorkers,
    memberMaxWorkers: Math.min(16, memberMaxWorkers ?? 1)
  }
  db.db
    .prepare(
      `INSERT INTO host_pools (name, config) VALUES (?, ?)
       ON CONFLICT(name) DO UPDATE SET config = excluded.config, updated_at = datetime('now')`
    )
    .run(name, JSON.stringify(config))
}

export function deleteHostPool(db: OrchestrationDb, name: string): void {
  db.db.prepare('DELETE FROM host_pools WHERE name = ?').run(name)
}

const MEMBER_SELECT = `SELECT m.*, s.size_class FROM host_pool_members m
  LEFT JOIN host_pool_member_sizes s ON s.instance_id = m.instance_id`

export function listPoolMembers(db: OrchestrationDb, pool?: string): StoredPoolMember[] {
  const rows = pool
    ? db.db.prepare(`${MEMBER_SELECT} WHERE m.pool = ? ORDER BY m.instance_id`).all(pool)
    : db.db.prepare(`${MEMBER_SELECT} ORDER BY m.pool, m.instance_id`).all()
  return rows.flatMap((row) => memberOf(row) ?? [])
}

export function getPoolMember(db: OrchestrationDb, instanceId: string): StoredPoolMember | null {
  return memberOf(db.db.prepare(`${MEMBER_SELECT} WHERE m.instance_id = ?`).get(instanceId))
}

export function insertPoolMember(
  db: OrchestrationDb,
  pool: string,
  instanceId: string,
  sizeClass: WorkWeight | null = null
): void {
  db.db
    .prepare(`INSERT INTO host_pool_members (instance_id, pool, state) VALUES (?, ?, 'creating')`)
    .run(instanceId, pool)
  if (sizeClass) {
    db.db
      .prepare('INSERT INTO host_pool_member_sizes (instance_id, size_class) VALUES (?, ?)')
      .run(instanceId, sizeClass)
  }
}

/**
 * Moves a member from one state to the next; false when it was no longer in `from` (another step
 * took it), so each step has one owner.
 */
export function moveMember(
  db: OrchestrationDb,
  instanceId: string,
  from: readonly PoolMemberState[],
  to: PoolMemberState,
  change: { environmentId?: string; recipeResult?: unknown; error?: string | null } = {}
): boolean {
  const placeholders = from.map(() => '?').join(', ')
  const result = db.db
    .prepare(
      `UPDATE host_pool_members SET state = ?,
         environment_id = COALESCE(?, environment_id),
         recipe_result = COALESCE(?, recipe_result),
         last_error = ?, idle_since = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE instance_id = ? AND state IN (${placeholders})`
    )
    .run(
      to,
      change.environmentId ?? null,
      change.recipeResult === undefined ? null : JSON.stringify(change.recipeResult),
      change.error ?? null,
      instanceId,
      ...from
    )
  const moved = Number(result.changes) > 0
  if (moved) {
    noteMemberChange(getPoolMember(db, instanceId), from, to)
  }
  return moved
}

function noteMemberChange(
  member: StoredPoolMember | null,
  from: readonly PoolMemberState[] | null,
  to: PoolMemberState | 'removed'
): void {
  if (member) {
    notePoolMemberChange({
      pool: member.pool,
      instanceId: member.instanceId,
      from,
      to,
      environmentId: member.environmentId,
      sizeClass: member.sizeClass ?? null
    })
  }
}

/** Starts (or clears, with null) the member's idle clock. */
export function setMemberIdleSince(
  db: OrchestrationDb,
  instanceId: string,
  idleSince: string | null
): void {
  db.db
    .prepare(
      `UPDATE host_pool_members SET idle_since = ? WHERE instance_id = ? AND state = 'ready'`
    )
    .run(idleSince, instanceId)
}

export function deletePoolMember(db: OrchestrationDb, instanceId: string): void {
  const member = getPoolMember(db, instanceId)
  db.db.prepare('DELETE FROM host_pool_members WHERE instance_id = ?').run(instanceId)
  db.db.prepare('DELETE FROM host_pool_member_sizes WHERE instance_id = ?').run(instanceId)
  // A place freed before anything was made is no member to report.
  if (member?.environmentId) {
    noteMemberChange(member, [member.state], 'removed')
  }
}
