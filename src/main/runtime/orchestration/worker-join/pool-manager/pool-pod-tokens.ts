import { createHash, timingSafeEqual } from 'node:crypto'
import type { ObservedPoolPod } from '../../../../../shared/orchestration/worker-join/pool-pod-plan'

type PodToken = { hash: string; madeAtMs: number }
/** Per pool: each pod's token hash (as its manager reported it) and the hashes a join already took. */
type PoolTokens = { byName: ReadonlyMap<string, PodToken>; used: ReadonlySet<string> }

const pools = new Map<string, PoolTokens>()

function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** The pods a manager sync reported; tokens of pods that are gone go with them. */
export function notePodTokens(pool: string, pods: readonly ObservedPoolPod[]): void {
  const byName = new Map(
    pods.flatMap((p) =>
      p.tokenHash ? [[p.name, { hash: p.tokenHash, madeAtMs: p.createdAtMs }] as const] : []
    )
  )
  const live = new Set([...byName.values()].map((t) => t.hash))
  const used = [...(pools.get(pool)?.used ?? [])].filter((hash) => live.has(hash))
  pools.set(pool, { byName, used: new Set(used) })
}

/**
 * Takes the named pod's token for one join: null unless it is that pod's token and no join took it,
 * in memory or, across coordinator restarts, as a member row that joined since the pod was made.
 * The returned release gives it back when that join fails before it is admitted.
 */
export function claimPodToken(
  pool: string,
  name: string,
  token: string | undefined,
  joinedSince: (madeAtMs: number) => boolean
): (() => void) | null {
  const tokens = pools.get(pool)
  const expected = tokens?.byName.get(name)
  if (!tokens || !expected || !token || joinedSince(expected.madeAtMs)) {
    return null
  }
  const hash = hashOf(token)
  const a = Buffer.from(hash)
  const b = Buffer.from(expected.hash)
  if (a.length !== b.length || !timingSafeEqual(a, b) || tokens.used.has(hash)) {
    return null
  }
  pools.set(pool, { ...tokens, used: new Set([...tokens.used, hash]) })
  return () => {
    const now = pools.get(pool)
    if (now) {
      pools.set(pool, { ...now, used: new Set([...now.used].filter((h) => h !== hash)) })
    }
  }
}

export function forgetPodTokens(pool: string): void {
  pools.delete(pool)
}
