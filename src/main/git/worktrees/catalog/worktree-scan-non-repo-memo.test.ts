import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readTranslatedWorktreeGraph } = vi.hoisted(() => ({ readTranslatedWorktreeGraph: vi.fn() }))

vi.mock('./worktree-list-reader', () => ({ readTranslatedWorktreeGraph }))

import {
  NON_REPO_WORKTREE_SCAN_TTL_MS,
  _resetWorktreeScanCacheForTests,
  bumpWorktreeScanGeneration,
  clearNonRepoWorktreeScanMemo,
  listWorktreeGraph,
  listWorktreesSharedStrict
} from './worktree-scan-cache'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import {
  invalidateWorktreeCatalogForRepo,
  readWorktreeCatalog
} from '../../../workspaces/catalog/repo-worktree-catalog-owner'

// Regression for #58441: a plain folder must not respawn `git worktree list` on every catalog poll.
const notARepo = (): Error =>
  Object.assign(new Error('Command failed: git worktree list --porcelain'), {
    code: 128,
    stderr: 'fatal: not a git repository (or any of the parent directories): .git'
  })

describe('non-repo worktree scan memo', () => {
  let dir: string

  beforeEach(async () => {
    _resetWorktreeScanCacheForTests()
    setWorktreeCatalogRouteResolver(null)
    readTranslatedWorktreeGraph.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    dir = await mkdtemp(join(tmpdir(), 'orca-non-repo-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    _resetWorktreeScanCacheForTests()
    await rm(dir, { recursive: true, force: true })
  })

  it('spawns Git once for consecutive non-repo refreshes and keeps strict callers rejecting', async () => {
    readTranslatedWorktreeGraph.mockRejectedValue(notARepo())
    await expect(listWorktreeGraph(dir)).resolves.toEqual([])
    await expect(listWorktreeGraph(dir)).resolves.toEqual([])
    await expect(listWorktreesSharedStrict(dir)).rejects.toThrow(/worktree list/)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  })

  it('does not memoize transient failures', async () => {
    readTranslatedWorktreeGraph.mockRejectedValue(
      Object.assign(new Error('git timed out after 30000ms'), { killed: true })
    )
    await listWorktreeGraph(dir)
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['clearNonRepoWorktreeScanMemo', () => clearNonRepoWorktreeScanMemo(dir)],
    ['bumpWorktreeScanGeneration', () => bumpWorktreeScanGeneration(dir)]
  ])('re-probes after %s', async (_name, invalidate) => {
    readTranslatedWorktreeGraph.mockRejectedValue(notARepo())
    await listWorktreeGraph(dir)
    invalidate()
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })

  it('re-probes after the TTL and when a .git entry appears', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    readTranslatedWorktreeGraph.mockRejectedValue(notARepo())
    await listWorktreeGraph(dir)
    vi.advanceTimersByTime(NON_REPO_WORKTREE_SCAN_TTL_MS - 1)
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2)
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)

    await mkdir(join(dir, '.git'))
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(3)
  })

  it('does not memoize a failure whose scan was overtaken by a generation bump', async () => {
    let fail!: (error: Error) => void
    readTranslatedWorktreeGraph.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject))
    )
    const pending = listWorktreeGraph(dir)
    bumpWorktreeScanGeneration(dir)
    fail(notARepo())
    await pending
    readTranslatedWorktreeGraph.mockResolvedValue([])
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })

  it('never memoizes WSL-routed scans', async () => {
    readTranslatedWorktreeGraph.mockRejectedValue(notARepo())
    await listWorktreeGraph(dir, { wslDistro: 'Ubuntu' })
    await listWorktreeGraph(dir, { wslDistro: 'Ubuntu' })
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })

  it('honors the caller signal while the memo checks for .git', async () => {
    readTranslatedWorktreeGraph.mockRejectedValue(notARepo())
    await listWorktreeGraph(dir)
    const controller = new AbortController()
    const pending = listWorktreesSharedStrict(dir, { signal: controller.signal })
    controller.abort(new Error('caller cancelled'))
    await expect(pending).rejects.toThrow('caller cancelled')
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1)
  })

  it('does not memoize a failure when catalog invalidation lands mid-scan', async () => {
    let fail!: (error: Error) => void
    readTranslatedWorktreeGraph.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject))
    )
    const pending = listWorktreeGraph(dir)
    await vi.waitFor(() => expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(1))
    // The owner must hold an entry for the repo for its invalidation to reach the scan cache.
    await readWorktreeCatalog(
      {
        id: 'memo-repo',
        path: dir,
        displayName: 'memo',
        badgeColor: 'blue',
        addedAt: 0,
        kind: 'git'
      },
      'local:default',
      { kind: 'desktop', maxAgeMs: 5_000 },
      { scan: async () => ({ kind: 'rows', worktrees: [] }) }
    )
    invalidateWorktreeCatalogForRepo('memo-repo')
    fail(notARepo())
    await pending
    readTranslatedWorktreeGraph.mockResolvedValue([])
    await listWorktreeGraph(dir)
    expect(readTranslatedWorktreeGraph).toHaveBeenCalledTimes(2)
  })
})
