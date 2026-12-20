// Incident (#52161): Four concurrent bulk worktree scanners (admin fingerprinting, sparse-checkout
// detection/revalidation, git-common polling, and head-identity scans) saturated all 4 Node libuv
// worker threads on 3,020-worktree repos while a 512-entry sparse-checkout cache thrashed at 0%.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  normalizeWorktreeFsScopeKey,
  withBackgroundWorktreeFsSlot
} from './worktree-background-fs-semaphore'
import {
  clearSparseCheckoutStateCache,
  detectSparseCheckoutCached
} from '../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { annotateSparseCheckoutStatus } from '../git/worktrees/catalog/worktree-listing'
import * as worktreeSparseState from '../git/worktrees/sparse-checkout/worktree-sparse-state'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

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
  it('caps simultaneous background FS slots at 2', async () => {
    let active = 0
    let maxActive = 0
    await Promise.all(
      Array.from({ length: 20 }, () =>
        withBackgroundWorktreeFsSlot(async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await Promise.resolve()
          await Promise.resolve()
          active -= 1
        })
      )
    )
    expect(maxActive).toBe(2)
  })

  it('serves awaited interactive probes ahead of queued background revalidations', async () => {
    const holdA = deferred<void>()
    const holdB = deferred<void>()
    const started: string[] = []

    const activeA = withBackgroundWorktreeFsSlot(async () => {
      started.push('active-a')
      await holdA.promise
    })
    const activeB = withBackgroundWorktreeFsSlot(async () => {
      started.push('active-b')
      await holdB.promise
    })
    const bg1 = withBackgroundWorktreeFsSlot(
      async () => {
        started.push('bg-1')
      },
      { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background }
    )
    const bg2 = withBackgroundWorktreeFsSlot(
      async () => {
        started.push('bg-2')
      },
      { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background }
    )
    const interactive = withBackgroundWorktreeFsSlot(
      async () => {
        started.push('interactive')
      },
      { priority: BACKGROUND_WORKTREE_FS_PRIORITY.interactive }
    )

    holdA.resolve()
    holdB.resolve()
    await Promise.all([activeA, activeB, bg1, bg2, interactive])

    expect(started.indexOf('interactive')).toBeLessThan(started.indexOf('bg-1'))
    expect(started.indexOf('interactive')).toBeLessThan(started.indexOf('bg-2'))
  })

  it('isolates stalled mount probes across repo/.git scope forms without colliding with repos named worktrees', async () => {
    expect(normalizeWorktreeFsScopeKey('/projects/app/worktrees')).not.toBe(
      normalizeWorktreeFsScopeKey('/projects/app')
    )
    expect(normalizeWorktreeFsScopeKey('/projects/app/.git')).toBe(
      normalizeWorktreeFsScopeKey('/projects/app')
    )

    vi.useFakeTimers()
    const hung1 = deferred<void>()
    const hung2 = deferred<void>()
    let badQueuedStarted = false

    const pBad1 = withBackgroundWorktreeFsSlot(() => hung1.promise, {
      scopeKey: '/mnt/stalled-repo/.git',
      stallReleaseMs: 50
    })
    const pBad2 = withBackgroundWorktreeFsSlot(() => hung2.promise, {
      scopeKey: '/mnt/stalled-repo/.git',
      stallReleaseMs: 50
    })
    const pBad3 = withBackgroundWorktreeFsSlot(
      async () => {
        badQueuedStarted = true
        return 'bad-3'
      },
      { scopeKey: '/mnt/stalled-repo', stallReleaseMs: 50 }
    )
    const pNestedWorktreesRepo = withBackgroundWorktreeFsSlot(async () => 'nested-ok', {
      scopeKey: '/mnt/stalled-repo/worktrees',
      stallReleaseMs: 50
    })

    await vi.advanceTimersByTimeAsync(60)
    await expect(pNestedWorktreesRepo).resolves.toBe('nested-ok')
    expect(badQueuedStarted).toBe(false)

    hung1.resolve()
    hung2.resolve()
    await Promise.all([pBad1, pBad2])
    await expect(pBad3).resolves.toBe('bad-3')
    expect(badQueuedStarted).toBe(true)
  })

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

  // Follow-up to #52161 (issue #75112). Exercise a cold cache and the multi-worktree precheck.
  it.each([1, 2])(
    'bounds sparse lookups across stalled repositories with %i worktrees',
    async (count) => {
      vi.useFakeTimers()
      const gate = deferred<boolean>()
      let active = 0
      let peak = 0
      const blocked = async (): Promise<boolean> => {
        peak = Math.max(peak, ++active)
        try {
          return await gate.promise
        } finally {
          active--
        }
      }
      vi.spyOn(worktreeSparseState, 'isRepoSparseCheckoutDisabled').mockImplementation(blocked)
      vi.spyOn(worktreeSparseState, 'detectSparseCheckout').mockImplementation(blocked)
      const scans = Promise.all(
        Array.from({ length: 7 }, (_, i) => {
          const repo = `/mnt/project-${i}`
          return annotateSparseCheckoutStatus(
            repo,
            Array.from({ length: count }, (_, n) => ({
              path: n ? `${repo}/wt` : repo,
              head: 'aaa',
              branch: 'refs/heads/test',
              isBare: false,
              isMainWorktree: n === 0
            }))
          )
        })
      )
      try {
        await vi.runAllTimersAsync()
        expect(peak).toBe(3)
      } finally {
        gate.resolve(true)
        await scans
      }
    }
  )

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

  it('short-circuits annotateSparseCheckoutStatus when repo config disables sparse checkout', async () => {
    const root = makeTempDir('orca-sparse-fast-')
    const repoDir = path.join(root, 'repo')
    mkdirSync(path.join(repoDir, '.git', 'worktrees', 'wt-1', 'info'), { recursive: true })
    writeFileSync(
      path.join(repoDir, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 0\n\tbare = false\n'
    )
    expect(await worktreeSparseState.isRepoSparseCheckoutDisabled(repoDir)).toBe(true)

    const worktreeDir = path.join(root, 'wt-1')
    mkdirSync(worktreeDir, { recursive: true })
    writeFileSync(
      path.join(worktreeDir, '.git'),
      `gitdir: ${path.join(repoDir, '.git', 'worktrees', 'wt-1')}\n`
    )
    writeFileSync(path.join(repoDir, '.git', 'worktrees', 'wt-1', 'commondir'), '../..\n')
    writeFileSync(
      path.join(repoDir, '.git', 'worktrees', 'wt-1', 'info', 'sparse-checkout'),
      'a/\n'
    )

    const detectSpy = vi.spyOn(worktreeSparseState, 'detectSparseCheckout')
    const nonSparse = await annotateSparseCheckoutStatus(repoDir, [
      {
        path: repoDir,
        head: 'aaa',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: worktreeDir,
        head: 'bbb',
        branch: 'refs/heads/feat',
        isBare: false,
        isMainWorktree: false
      }
    ])
    expect(nonSparse.every((wt) => !wt.isSparse)).toBe(true)
    expect(detectSpy).toHaveBeenCalledTimes(0)

    writeFileSync(
      path.join(repoDir, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n'
    )
    writeFileSync(
      path.join(repoDir, '.git', 'worktrees', 'wt-1', 'config.worktree'),
      '[core]\n\tsparseCheckout = true\n'
    )
    expect(await worktreeSparseState.isRepoSparseCheckoutDisabled(repoDir)).toBe(false)

    const withSparse = await annotateSparseCheckoutStatus(repoDir, [
      {
        path: repoDir,
        head: 'aaa',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: worktreeDir,
        head: 'bbb',
        branch: 'refs/heads/feat',
        isBare: false,
        isMainWorktree: false
      }
    ])
    expect(detectSpy).toHaveBeenCalledTimes(2)
    expect(withSparse[0]?.isSparse).toBeFalsy()
    expect(withSparse[1]?.isSparse).toBe(true)
    expect(await detectSparseCheckoutCached(repoDir, worktreeDir)).toBe(true)
  })
})
