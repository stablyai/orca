import { beforeEach, describe, expect, it, vi } from 'vitest'
import { analyzeWorkspaceSpace } from './workspace-space-analysis'
import { WorkspaceSpaceScanCancelledError } from './workspace-space-scan-control'
import { persistWorkspaceSpaceAnalysisSnapshot } from './workspace-space-analysis-snapshot'
import { cancelWorkspaceSpaceScan, runWorkspaceSpaceScan } from './workspace-space-scan-runner'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceScanProgress
} from '../../../shared/workspace-disk-space/workspace-space-types'
import type { WorkspaceSpaceScanStore } from './workspace-space-scan-store'

vi.mock('./workspace-space-analysis', () => ({ analyzeWorkspaceSpace: vi.fn() }))
vi.mock('./workspace-space-analysis-snapshot', () => ({
  persistWorkspaceSpaceAnalysisSnapshot: vi.fn()
}))
vi.mock('../../utility-worker-host/heavy-worker-spawn', () => ({
  retryHeavyWorkers: vi.fn()
}))

const store: WorkspaceSpaceScanStore = {
  getRepos: () => [],
  getProfileStorageDirectory: () => '/profile'
}

function analysis(scannedAt: number): WorkspaceSpaceAnalysis {
  return {
    scannedAt,
    totalSizeBytes: 0,
    reclaimableBytes: 0,
    worktreeCount: 0,
    scannedWorktreeCount: 0,
    unavailableWorktreeCount: 0,
    repos: [],
    worktrees: []
  }
}

function runningProgress(scanId: string, scannedWorktreeCount = 0): WorkspaceSpaceScanProgress {
  return {
    scanId,
    state: 'running',
    startedAt: 1,
    updatedAt: 1,
    totalRepoCount: 1,
    scannedRepoCount: 0,
    totalWorktreeCount: 1,
    scannedWorktreeCount,
    currentRepoDisplayName: null,
    currentWorktreeDisplayName: null
  }
}

beforeEach(() => {
  vi.mocked(analyzeWorkspaceSpace).mockReset()
  vi.mocked(persistWorkspaceSpaceAnalysisSnapshot).mockReset()
})

describe('workspace space scan runner', () => {
  it('joins concurrent requests into one scan and hands both the same result', async () => {
    const completed = analysis(1)
    let scans = 0
    vi.mocked(analyzeWorkspaceSpace).mockImplementation(async (_store, options) => {
      scans += 1
      options?.onProgress?.(runningProgress(options?.scanId ?? '1'))
      return completed
    })
    const seen: string[] = []
    const [first, second] = await Promise.all([
      runWorkspaceSpaceScan(store, () => seen.push('first')),
      runWorkspaceSpaceScan(store, () => seen.push('second'))
    ])
    expect(scans).toBe(1)
    expect(first).toEqual({ ok: true, analysis: completed })
    expect(second).toEqual({ ok: true, analysis: completed })
    // The joiner subscribed after the scan's synchronous first progress, as documented.
    expect(seen).toEqual(['first'])
    expect(persistWorkspaceSpaceAnalysisSnapshot).toHaveBeenCalledWith('/profile', completed)
  })

  it('gives a joiner only progress emitted after it joined', async () => {
    const controls: {
      emit?: (count: number) => void
      resolve?: (analysis: WorkspaceSpaceAnalysis) => void
    } = {}
    vi.mocked(analyzeWorkspaceSpace).mockImplementation(
      (_store, options) =>
        new Promise<WorkspaceSpaceAnalysis>((resolve) => {
          controls.emit = (count) => options?.onProgress?.(runningProgress('1', count))
          controls.resolve = resolve
        })
    )
    const starterFrames: number[] = []
    const joinerFrames: number[] = []
    const scan = runWorkspaceSpaceScan(store, (progress) =>
      starterFrames.push(progress.scannedWorktreeCount)
    )
    controls.emit?.(1)
    const joiner = runWorkspaceSpaceScan(store, (progress) =>
      joinerFrames.push(progress.scannedWorktreeCount)
    )
    controls.emit?.(2)
    controls.resolve?.(analysis(1))
    await Promise.all([scan, joiner])
    expect(starterFrames).toEqual([1, 2])
    expect(joinerFrames).toEqual([2])
  })

  it('aborts the shared scan once and resolves every caller as cancelled', async () => {
    vi.mocked(analyzeWorkspaceSpace).mockImplementation(
      (_store, options) =>
        new Promise<WorkspaceSpaceAnalysis>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new WorkspaceSpaceScanCancelledError()),
            { once: true }
          )
        })
    )
    const scan = runWorkspaceSpaceScan(store, () => {})
    const joiner = runWorkspaceSpaceScan(store, () => {})
    expect(cancelWorkspaceSpaceScan()).toBe(true)
    expect(cancelWorkspaceSpaceScan()).toBe(false)
    await expect(scan).resolves.toEqual({ ok: false, cancelled: true })
    await expect(joiner).resolves.toEqual({ ok: false, cancelled: true })
    expect(persistWorkspaceSpaceAnalysisSnapshot).not.toHaveBeenCalled()
    expect(cancelWorkspaceSpaceScan()).toBe(false)
  })

  it('propagates scan failures and clears the shared slot for the next scan', async () => {
    vi.mocked(analyzeWorkspaceSpace).mockRejectedValueOnce(new Error('du timed out'))
    await expect(runWorkspaceSpaceScan(store, () => {})).rejects.toThrow('du timed out')
    vi.mocked(analyzeWorkspaceSpace).mockImplementation(async () => analysis(2))
    await expect(runWorkspaceSpaceScan(store, () => {})).resolves.toEqual({
      ok: true,
      analysis: analysis(2)
    })
  })
})
