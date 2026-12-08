import type { OrchestrationDb } from '../orchestration-db'
import type {
  JoinablePool,
  JoinablePoolInput
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { JoinablePoolInputSchema } from '../../../../../shared/orchestration/worker-join/worker-join-params'

/** Rows of `joinable_pools` (schema: worker-join-schema.ts); config is the input minus its name. */

function text(row: Record<string, unknown>, key: string): string | null {
  const value = row[key]
  return typeof value === 'string' ? value : null
}

function poolOf(row: Record<string, unknown>): JoinablePool | null {
  const name = text(row, 'name')
  if (!name) {
    return null
  }
  try {
    const parsed = JoinablePoolInputSchema.safeParse({
      ...JSON.parse(text(row, 'config') ?? 'null'),
      name
    })
    return parsed.success ? { ...parsed.data, createdAt: text(row, 'created_at') ?? '' } : null
  } catch {
    return null
  }
}

export function listJoinablePools(db: OrchestrationDb): JoinablePool[] {
  return db.db
    .prepare('SELECT * FROM joinable_pools ORDER BY name')
    .all()
    .flatMap((row) => poolOf(row) ?? [])
}

export function getJoinablePool(db: OrchestrationDb, name: string): JoinablePool | null {
  const row = db.db.prepare('SELECT * FROM joinable_pools WHERE name = ?').get(name)
  return row ? poolOf(row) : null
}

/** Creates the pool or replaces its settings; its creation time and links stay. */
export function createJoinablePool(db: OrchestrationDb, input: JoinablePoolInput): JoinablePool {
  const { name, ...config } = JoinablePoolInputSchema.parse(input)
  db.db
    .prepare(
      `INSERT INTO joinable_pools (name, config, created_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(name) DO UPDATE SET config = excluded.config`
    )
    .run(name, JSON.stringify(config))
  const stored = getJoinablePool(db, name)
  if (!stored) {
    throw new Error('Joinable pool was not stored')
  }
  return stored
}

export function deleteJoinablePool(db: OrchestrationDb, name: string): boolean {
  return Number(db.db.prepare('DELETE FROM joinable_pools WHERE name = ?').run(name).changes) > 0
}
