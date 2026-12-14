import type { OrchestrationDb } from '../orchestration-db'
import type {
  JoinablePool,
  JoinablePoolInput,
  JoinablePoolSize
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
  const { name, ...parsed } = JoinablePoolInputSchema.parse(input)
  // An edit from the form keeps what the manager last reported.
  const stored = getJoinablePool(db, name)
  const runningImage = parsed.runningImage ?? stored?.runningImage
  const podSizes = parsed.podSizes ?? stored?.podSizes
  const config = {
    ...parsed,
    ...(runningImage ? { runningImage } : {}),
    ...(podSizes ? { podSizes } : {})
  }
  db.db
    .prepare(
      `INSERT INTO joinable_pools (name, config, created_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(name) DO UPDATE SET config = excluded.config`
    )
    .run(name, JSON.stringify(config))
  const saved = getJoinablePool(db, name)
  if (!saved) {
    throw new Error('Joinable pool was not stored')
  }
  return saved
}

/** Records the pod sizes its manager reported (by pod name); false when they did not change. */
export function notePoolPodSizes(
  db: OrchestrationDb,
  name: string,
  podSizes: Record<string, JoinablePoolSize>
): boolean {
  const pool = getJoinablePool(db, name)
  if (!pool || JSON.stringify(pool.podSizes ?? {}) === JSON.stringify(podSizes)) {
    return false
  }
  const { createdAt: _createdAt, ...input } = pool
  const parsed = JoinablePoolInputSchema.safeParse({ ...input, podSizes })
  if (!parsed.success) {
    return false
  }
  createJoinablePool(db, parsed.data)
  return true
}

export function deleteJoinablePool(db: OrchestrationDb, name: string): boolean {
  return Number(db.db.prepare('DELETE FROM joinable_pools WHERE name = ?').run(name).changes) > 0
}

function imageRepository(image: string): string {
  return image.split('@')[0] ?? ''
}

/**
 * The manager reports the image it runs. When that changed since its last report (a helm upgrade
 * outside Orca), the pool's image follows it; an edit in Orca still waiting for its upgrade stays.
 * The manager is not trusted with the owner's settings: only a new digest of the pool's own
 * repository is taken; another repository stays as drift for the owner to settle.
 */
export function noteRunningImage(db: OrchestrationDb, name: string, image: string): boolean {
  const pool = getJoinablePool(db, name)
  if (
    !pool ||
    !image ||
    pool.runningImage === image ||
    imageRepository(image) !== imageRepository(pool.image)
  ) {
    return false
  }
  const { createdAt: _createdAt, ...input } = pool
  const parsed = JoinablePoolInputSchema.safeParse({ ...input, image, runningImage: image })
  if (!parsed.success) {
    return false
  }
  createJoinablePool(db, parsed.data)
  return true
}
