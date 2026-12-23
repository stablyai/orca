import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as crossPlatformPath from '../../../../../../shared/file-access/cross-platform-path'
import * as hostIdentity from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import { WorkspaceCleanupBlockerIndex } from './workspace-cleanup-ancestor-skips'
import { startWorkspaceCleanupBackgroundRemoval } from './workspace-cleanup-background-removal'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

// Guards STA-21370: background removal blocker checks must scale with N * depth, not N^2.
async function runAllFailingBatch(
  count: number,
  depth: number
): Promise<{
  normalizeCalls: number
  hostKeyCalls: number
  result: WorkspaceCleanupRemoveResult
}> {
  const prefix = Array.from({ length: depth - 1 }, (_, i) => `d${i}`).join('/')
  const candidates = Array.from({ length: count }, (_, i) =>
    makeCandidate({
      executionHostId: 'local',
      worktreeId: `wt-${i}`,
      displayName: `wt-${i}`,
      path: `/${prefix}/item-${i}`
    })
  )

  const normalizeSpy = vi.spyOn(crossPlatformPath, 'normalizeRuntimePathForComparison')
  const hostKeySpy = vi.spyOn(hostIdentity, 'getWorkspaceCleanupHostIdentity')
  try {
    const done = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    startWorkspaceCleanupBackgroundRemoval({
      candidates,
      removeCandidates: ([worktreeId]) =>
        Promise.resolve({
          removedIds: [],
          removedIdentities: [],
          failures: [
            {
              worktreeId,
              executionHostId: 'local',
              displayName: worktreeId,
              message: 'failed'
            }
          ]
        }),
      onProgress: () => {},
      onResult: (result) => done.resolve(result)
    })
    const result = await done.promise
    return {
      normalizeCalls: normalizeSpy.mock.calls.length,
      hostKeyCalls: hostKeySpy.mock.calls.length,
      result
    }
  } finally {
    normalizeSpy.mockRestore()
    hostKeySpy.mockRestore()
  }
}

describe('workspace cleanup blocker indexing performance contract', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('scales blocker checks linearly with N * depth instead of N^2 when all candidates fail', async () => {
    const smallShallow = await runAllFailingBatch(75, 4)
    const largeShallow = await runAllFailingBatch(750, 4)
    const smallDeep = await runAllFailingBatch(75, 8)

    expect(smallShallow.result.failures).toHaveLength(75)
    expect(largeShallow.result.failures).toHaveLength(750)
    expect(smallDeep.result.failures).toHaveLength(75)

    // 3 normalizations per candidate (sort key, lookup and index insert), independent of prior failures.
    expect(smallShallow.normalizeCalls).toBe(225)
    expect(largeShallow.normalizeCalls).toBe(2_250)
    expect(smallDeep.normalizeCalls).toBe(225)

    // Per candidate: 1 lookup key + (depth + 1) strict ancestor keys = depth + 2.
    expect(smallShallow.hostKeyCalls).toBe(450)
    expect(largeShallow.hostKeyCalls).toBe(4_500)
    expect(smallDeep.hostKeyCalls).toBe(750)
  })

  it('clears the batch blocker index on handoff while an unrelated deletion remains pending', async () => {
    const hung = makeCandidate({ executionHostId: 'local', worktreeId: 'wt-hung', path: '/hung' })
    const failed = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wt-fail',
      path: '/repo/a/b/c'
    })
    const child = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wt-child',
      path: '/tree/sub/leaf'
    })
    const parent = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'wt-parent',
      path: '/tree/sub'
    })

    const hungDeferred = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const childDeferred = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const clearSpy = vi.spyOn(WorkspaceCleanupBlockerIndex.prototype, 'clear')
    const lateRemoved: string[] = []
    let batchDone = false

    try {
      startWorkspaceCleanupBackgroundRemoval({
        candidates: [hung, failed, child, parent],
        removalTimeoutMs: 100,
        removalSettlementGraceMs: 20,
        removeCandidates: ([worktreeId]) => {
          if (worktreeId === hung.worktreeId) {
            return hungDeferred.promise
          }
          if (worktreeId === child.worktreeId) {
            return childDeferred.promise
          }
          if (worktreeId === failed.worktreeId) {
            return Promise.resolve({
              removedIds: [],
              removedIdentities: [],
              failures: [
                {
                  worktreeId,
                  executionHostId: 'local',
                  displayName: worktreeId,
                  message: 'failed'
                }
              ]
            })
          }
          return Promise.resolve({
            removedIds: [worktreeId],
            removedIdentities: [`local\0${worktreeId}`],
            failures: []
          })
        },
        onProgress: () => {},
        onResult: () => {
          batchDone = true
        },
        onLateResult: (result) => {
          lateRemoved.push(...result.removedIds)
        }
      })

      // Both hung and child time out; batch finishes and must clear its blocker index immediately.
      await vi.advanceTimersByTimeAsync(300)
      expect(batchDone).toBe(true)
      expect(clearSpy).toHaveBeenCalledTimes(1)

      // Post-batch ancestor retry must still work from the separate retained index.
      childDeferred.resolve({
        removedIds: [child.worktreeId],
        removedIdentities: [`local\0${child.worktreeId}`],
        failures: []
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(lateRemoved).toEqual([child.worktreeId, parent.worktreeId])
      // Post-batch state also clears once no provisional skipped ancestors remain.
      expect(clearSpy).toHaveBeenCalledTimes(2)
    } finally {
      clearSpy.mockRestore()
    }
  })
})
