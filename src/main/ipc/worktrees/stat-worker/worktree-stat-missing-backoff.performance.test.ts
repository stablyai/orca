// Perf contract: missing paths (ENOENT) in WorktreeStatQueries and startGitCommonPolling must back off
// instead of continuously hammering stat() across all libuv threads, while recovering when paths reappear.
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsState = vi.hoisted(() => ({
  existingDirs: new Set<string>(),
  stats: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const enoent = (target: string) =>
    Object.assign(new Error(`ENOENT: ${target}`), { code: 'ENOENT' })
  return {
    ...actual,
    stat: async (target: string) => {
      fsState.stats += 1
      if (!fsState.existingDirs.has(String(target))) {
        throw enoent(String(target))
      }
      return {
        mtimeMs: 1,
        ctimeMs: 1,
        ino: 1,
        size: 1,
        isFile: () => false,
        isDirectory: () => true
      }
    },
    readdir: async (target: string) => {
      if (!fsState.existingDirs.has(String(target))) {
        throw enoent(String(target))
      }
      return []
    }
  }
})

import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import { startGitCommonPolling } from '../git/worktree-git-common-polling'
import { installWorktreeStatWorker } from './worktree-stat-client'
import { createWorktreeStatDispatcher } from './worktree-stat-dispatcher'
import { WorktreeStatQueries } from './worktree-stat-queries'

describe('missing path stat backoff performance contracts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
    vi.setSystemTime(1_000_000)
    fsState.existingDirs.clear()
    fsState.stats = 0
  })

  afterEach(() => {
    installWorktreeStatWorker()
    vi.useRealTimers()
  })

  it('gates repeated ENOENT stats for missing commonDirPath and recovers when path reappears', async () => {
    const queries = new WorktreeStatQueries()
    const commonDirPath = join('/', 'private', 'tmp', 'gone-repo', '.git')
    const query = {
      type: 'git-common' as const,
      owner: 1,
      commonDirPath,
      includePrimary: true,
      forceFullScan: false,
      reconcile: false,
      statusRefPaths: []
    }

    const first = await queries.run(query, 1)
    expect(first).toMatchObject({
      type: 'git-common',
      rootStatMissing: true,
      commonDirMissing: true
    })
    const statsAfterFirst = fsState.stats
    expect(statsAfterFirst).toBeGreaterThan(0)

    // Repeated polls within the 5s backoff window issue zero stat() syscalls.
    for (let i = 1; i <= 10; i += 1) {
      vi.setSystemTime(1_000_000 + i * 400)
      const next = await queries.run({ ...query, previous: i }, i + 1)
      expect(next).toMatchObject({ rootStatMissing: true, commonDirMissing: true })
    }
    expect(fsState.stats).toBe(statsAfterFirst)

    // After backoff expires, only a single stat(commonDirPath) probe runs if still missing.
    vi.setSystemTime(1_000_000 + 6_000)
    await queries.run({ ...query, previous: 11 }, 12)
    expect(fsState.stats).toBe(statsAfterFirst + 1)

    // When the path reappears and a forced full scan (e.g. window reveal) runs, it recovers immediately.
    fsState.existingDirs.add(commonDirPath)
    fsState.existingDirs.add(join(commonDirPath, 'worktrees'))
    const recovered = await queries.run({ ...query, forceFullScan: true, previous: 12 }, 13)
    expect(recovered).toMatchObject({ type: 'git-common', rootStatMissing: false })
    expect('commonDirMissing' in recovered && recovered.commonDirMissing).toBeFalsy()
  })

  it('gates repeated ENOENT directory checks and recovers after backoff when created', async () => {
    const queries = new WorktreeStatQueries()
    const worktreesDir = join('/', 'private', 'tmp', 'no-wt-repo', '.git', 'worktrees')

    expect(await queries.run({ type: 'directory', path: worktreesDir }, 1)).toEqual({
      type: 'directory',
      exists: false
    })
    expect(fsState.stats).toBe(1)

    // Within 5s backoff window, repeated 2s existence polls do zero stat() calls.
    vi.setSystemTime(1_002_000)
    expect(await queries.run({ type: 'directory', path: worktreesDir }, 2)).toEqual({
      type: 'directory',
      exists: false
    })
    expect(fsState.stats).toBe(1)

    // Once created and backoff expires, it detects the directory and clears backoff.
    fsState.existingDirs.add(worktreesDir)
    vi.setSystemTime(1_006_000)
    expect(await queries.run({ type: 'directory', path: worktreesDir }, 3)).toEqual({
      type: 'directory',
      exists: true
    })
    expect(fsState.stats).toBe(2)
  })

  it('backs off startGitCommonPolling ticks and skips pokes for a missing commonDirPath', async () => {
    const dispatch = createWorktreeStatDispatcher()
    const worker = inProcessWorker(dispatch)
    installWorktreeStatWorker(worker.factory)

    const commonDirPath = join('/', 'private', 'tmp', 'deleted-poll-repo', '.git')
    const polling = await startGitCommonPolling(
      commonDirPath,
      () => {},
      2_000,
      { isWindowVisible: () => true, onWindowBecameVisible: () => () => {} },
      undefined,
      true
    )
    try {
      const initialStats = fsState.stats
      expect(initialStats).toBeGreaterThan(0)
      // Pokes while backed off on a missing commonDirPath are skipped.
      expect(polling.poke()).toBe(false)

      // Advance 60s (would be 30 ticks * ~7 stats = ~210 stats without backoff).
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fsState.stats - initialStats).toBeLessThanOrEqual(4)
    } finally {
      await polling.unsubscribe()
    }
  })
})
