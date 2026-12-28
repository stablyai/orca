// Incident (#52161): Four concurrent bulk worktree scanners (admin fingerprinting, sparse-checkout
// detection/revalidation, git-common polling, and head-identity scans) saturated all 4 Node libuv
// worker threads on 3,020-worktree repos while a 512-entry sparse-checkout cache thrashed at 0%.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withBackgroundWorktreeFsSlot } from './worktree-background-fs-semaphore'
import {
  clearSparseCheckoutStateCache,
  detectSparseCheckoutCached
} from '../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import * as worktreeSparseState from '../git/worktrees/sparse-checkout/worktree-sparse-state'

const tempDirs: string[] = []

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  clearSparseCheckoutStateCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('worktree background FS libuv-bound contract', () => {
  it('bounds total in-flight probes to <= 3 across distinct stalled scopes so libuv is never exhausted', async () => {
    vi.useFakeTimers()
    const gates = Array.from({ length: 4 }, () => deferred<void>())
    let inFlight = 0
    let maxInFlight = 0
    const runs = gates.map((gate, index) =>
      withBackgroundWorktreeFsSlot(
        async () => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          try {
            await gate.promise
          } finally {
            inFlight -= 1
          }
        },
        { scopeKey: `/mnt/stalled-${index}`, stallReleaseMs: 50, boundStallReleases: true }
      )
    )

    await vi.advanceTimersByTimeAsync(200)
    expect(maxInFlight).toBe(3)
    expect(inFlight).toBe(3)

    // When the early-released probe recovers, the allowance transfers so a healthy probe proceeds while staying <= 3.
    gates[0]!.resolve()
    await runs[0]
    await Promise.resolve()
    expect(maxInFlight).toBe(3)
    expect(inFlight).toBe(3)

    for (const gate of gates.slice(1)) {
      gate.resolve()
    }
    await Promise.all(runs.slice(1))
    expect(inFlight).toBe(0)
  })

  it('retains > 512 sparse-checkout cache entries without eviction thrashing', async () => {
    const detectSpy = vi.spyOn(worktreeSparseState, 'detectSparseCheckout').mockResolvedValue(false)
    const entryCount = 600
    const repoPath = '/tmp/orca-retention-repo'

    for (let i = 0; i < entryCount; i += 1) {
      await detectSparseCheckoutCached(repoPath, `${repoPath}-wt-${i}`)
    }
    expect(detectSpy).toHaveBeenCalledTimes(600)

    // Revisiting every entry must hit cache with 0 additional probes (old 512 cap evicted all 600).
    for (let i = 0; i < entryCount; i += 1) {
      await detectSparseCheckoutCached(repoPath, `${repoPath}-wt-${i}`)
    }
    expect(detectSpy).toHaveBeenCalledTimes(600)
  })
})
