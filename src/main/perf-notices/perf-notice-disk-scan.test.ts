import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { composeWorktreeId } from '../../shared/worktree/id'

const { statfs } = vi.hoisted(() => ({ statfs: vi.fn() }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  statfs
}))
vi.mock('electron', () => ({ webContents: {} }))
vi.mock('../browser/guest-lifecycle/manager/browser-manager', () => ({ browserManager: {} }))

const GB = 1024 ** 3
const HEALTHY = { bavail: 200, bsize: GB, blocks: 500 }
const FULL = { bavail: 1, bsize: GB, blocks: 500 }
const fixture = join(tmpdir(), 'orca-disk-warning-fixture')
const workspaceDir = join(fixture, 'workspaces')
const fullWorkspace = join(workspaceDir, 'mount-at-workspace')
const hungWorkspace = join(fixture, 'hung-volume', 'workspace-a')
const hungNeighbor = join(fixture, 'hung-volume', 'workspace-b')
const repo: Repo = {
  id: 'repo',
  path: join(fixture, 'checkout'),
  displayName: 'checkout',
  badgeColor: '#000',
  addedAt: 1,
  kind: 'git'
}

function diskStore(paths: string[]) {
  return {
    getSettings: () => ({ workspaceDir, nestWorkspaces: false }),
    getRepos: () => [repo],
    getAllWorktreeMetaForHost: () =>
      Object.fromEntries(paths.map((path) => [composeWorktreeId(repo.id, path), {}]))
  }
}

beforeEach(() => {
  vi.resetModules()
  statfs.mockReset()
})

afterEach(() => vi.useRealTimers())

it('keeps one native read pending when a volume misses the watchdog deadline', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  vi.useFakeTimers()
  let settleVolume!: (value: typeof HEALTHY) => void
  const pendingVolume = new Promise<typeof HEALTHY>((resolve) => {
    settleVolume = resolve
  })
  statfs.mockImplementation((path: string) => {
    if (path === hungWorkspace || path === hungNeighbor) {
      return pendingVolume
    }
    return Promise.resolve(path === fullWorkspace ? FULL : HEALTHY)
  })
  const paths = [hungWorkspace, hungNeighbor]
  const store = diskStore(paths)

  const bounded = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(15_000)
  await expect(bounded).resolves.toEqual({ disk: null, memory: null })

  paths.splice(0, paths.length, fullWorkspace)
  await expect(readPerfNoticeSignals(store)).resolves.toEqual({ disk: null, memory: null })

  settleVolume(HEALTHY)
  await vi.advanceTimersByTimeAsync(0)
  await expect(readPerfNoticeSignals(store)).resolves.toEqual({
    disk: { freeBytes: GB, totalBytes: 500 * GB },
    memory: null
  })
})

it('discards an in-flight reading from a volume removed from the workspace catalog', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  vi.useFakeTimers()
  const paths = [fullWorkspace]
  const store = diskStore(paths)
  let finishRemovedVolume!: (value: typeof FULL) => void
  const removedVolume = new Promise<typeof FULL>((resolve) => {
    finishRemovedVolume = resolve
  })
  statfs.mockImplementation((path: string) =>
    path === fullWorkspace ? removedVolume : Promise.resolve(HEALTHY)
  )

  const oldResult = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(0)
  paths.pop()
  finishRemovedVolume(FULL)
  await expect(oldResult).resolves.toEqual({ disk: null, memory: null })
  await expect(readPerfNoticeSignals(store)).resolves.toEqual({
    disk: { freeBytes: 200 * GB, totalBytes: 500 * GB },
    memory: null
  })
})

it('a memory-only request never starts or waits for a disk scan', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  // A hung volume: joined or started, this scan would hold the reply to its deadline.
  statfs.mockImplementation(() => new Promise(() => {}))
  const store = diskStore([hungWorkspace])

  await expect(readPerfNoticeSignals(store, { includeDisk: false })).resolves.toEqual({
    disk: null,
    memory: null
  })
  expect(statfs).not.toHaveBeenCalled()
})
