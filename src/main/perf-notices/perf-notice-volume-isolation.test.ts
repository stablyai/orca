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

it('finds a full disk mounted at a workspace even when another volume never replies', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  vi.useFakeTimers()
  const hungChild = join(hungWorkspace, 'workspace')
  statfs.mockImplementation((path: string) => {
    if (path === hungWorkspace || path === hungChild || path === hungNeighbor) {
      return new Promise(() => {})
    }
    return Promise.resolve(path === fullWorkspace ? FULL : HEALTHY)
  })

  const result = readPerfNoticeSignals(
    diskStore([hungWorkspace, hungChild, hungNeighbor, fullWorkspace])
  )
  await vi.advanceTimersByTimeAsync(15_000)

  expect(await result).toEqual({ disk: { freeBytes: GB, totalBytes: 500 * GB } })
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
  await expect(oldResult).resolves.toEqual({ disk: null })
  await expect(readPerfNoticeSignals(store)).resolves.toEqual({
    disk: { freeBytes: 200 * GB, totalBytes: 500 * GB }
  })
})

it('resumes with the unprobed disks after two native reads outlive the scan', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  vi.useFakeTimers()
  const slowA = join(fixture, 'slow-a', 'workspace')
  const slowB = join(fixture, 'slow-b', 'workspace')
  const finishSlowReads: (() => void)[] = []
  statfs.mockImplementation((path: string) => {
    if (path === slowA || path === slowB) {
      return new Promise((resolve) => {
        finishSlowReads.push(() => resolve(HEALTHY))
      })
    }
    return Promise.resolve(path === fullWorkspace ? FULL : HEALTHY)
  })
  // Keep the last two paths equally close to slowA so probing slowB fills the second slot.
  const store = diskStore([slowA, slowB, fullWorkspace])

  const first = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(15_000)
  await first
  expect(vi.getTimerCount()).toBe(0)
  for (const finish of finishSlowReads.splice(0)) {
    finish()
  }
  await vi.advanceTimersByTimeAsync(0)

  const resumed = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await resumed).toEqual({ disk: { freeBytes: GB, totalBytes: 500 * GB } })
})

it('refreshes reachable disks while a stalled ancestor still owns deferred paths', async () => {
  const { readPerfNoticeSignals } = await import('./perf-notice-signals')
  vi.useFakeTimers()
  const hungChild = join(hungWorkspace, 'workspace')
  let nowFull = false
  statfs.mockImplementation((path: string) => {
    if (path === hungWorkspace || path === hungChild) {
      return new Promise(() => {})
    }
    return Promise.resolve(path === fullWorkspace && nowFull ? FULL : HEALTHY)
  })
  const store = diskStore([hungWorkspace, hungChild, fullWorkspace])

  const initial = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(15_000)
  await expect(initial).resolves.toEqual({ disk: { freeBytes: 200 * GB, totalBytes: 500 * GB } })

  nowFull = true
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  const refreshed = readPerfNoticeSignals(store)
  await vi.advanceTimersByTimeAsync(15_000)
  await expect(refreshed).resolves.toEqual({ disk: { freeBytes: GB, totalBytes: 500 * GB } })
})
