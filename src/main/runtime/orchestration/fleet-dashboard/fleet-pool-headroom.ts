import { errorMessage } from '#shared/errors/error-message'
import type { HostPool } from '../../../../shared/orchestration/hosts/host-pool-contract'
import type { PoolHeadroom } from '../../../../shared/orchestration/hosts/host-pool-limits'
import { POOL_HEADROOM_LIST_MAX_AGE_MS, readPoolHeadroom } from '../hosts/pools/host-pool-growth'

/** A quota read runs the pool's capacity step (a cluster call), so the dashboard shows the last
 *  read and refreshes it in the background at most this often. */
export const POOL_HEADROOM_MAX_AGE_MS = 30_000

type Cached = { headroom: PoolHeadroom | null; error: string | null; at: string; atMs: number }

const cache = new Map<string, Cached>()
const reading = new Set<string>()

export type CachedPoolHeadroom = {
  headroom: PoolHeadroom | null
  error: string | null
  at: string | null
}

/** The last read (never waits for the cluster); a stale or missing one is refreshed behind, and
 *  `onRefreshed` runs once it lands so open dashboards re-read. */
export function cachedPoolHeadroom(
  pool: HostPool,
  onRefreshed: () => void,
  nowMs: number = Date.now()
): CachedPoolHeadroom {
  const last = cache.get(pool.name)
  if ((!last || nowMs - last.atMs > POOL_HEADROOM_MAX_AGE_MS) && !reading.has(pool.name)) {
    reading.add(pool.name)
    void readPoolHeadroom(pool, POOL_HEADROOM_LIST_MAX_AGE_MS)
      .then(
        (headroom) => ({ headroom, error: null }),
        (error: unknown) => ({
          headroom: null,
          error: errorMessage(error)
        })
      )
      .then((read) => {
        const at = new Date()
        cache.set(pool.name, { ...read, at: at.toISOString(), atMs: at.getTime() })
        reading.delete(pool.name)
        onRefreshed()
      })
  }
  return last
    ? { headroom: last.headroom, error: last.error, at: last.at }
    : { headroom: null, error: null, at: null }
}
