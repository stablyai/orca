// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { makeFacetCandidate as makeCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { useWorkspaceCleanupRemoval } from './use-workspace-cleanup-removal'
import { useWorkspaceCleanupRunStore } from './run/workspace-cleanup-run-store'
import { isWorkspaceCleanupRemovalBusy } from './workspace-cleanup-removal-candidates'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './run/WorkspaceCleanupRunCardContent'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), custom: vi.fn() }
}))

// Production timeout (120s) plus settlement grace (5s).
const UNRESOLVED_AFTER_MS = 125_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('api', { workspaceCleanup: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWorkspaceCleanupRunStore.setState({ run: null, minimized: false })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('workspace cleanup kept replacement folder settlement', () => {
  it('preserves real failures and stops a stale kept attempt from clearing its successor', async () => {
    const keptRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/kept-sibling',
      displayName: 'feat/kept-sibling',
      path: '/repo/kept-sibling'
    })
    const failedRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/real-failure',
      displayName: 'feat/real-failure',
      path: '/repo/real-failure'
    })
    const retriedRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/retried-row',
      displayName: 'feat/retried-row',
      path: '/repo/retried-row'
    })
    const stalePending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const retryPending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    let retriedCalls = 0

    useAppStore.setState({
      removeWorkspaceCleanupCandidates: ([worktreeId]) => {
        if (worktreeId === keptRow.worktreeId) {
          return Promise.resolve({
            removedIds: [],
            removedIdentities: [],
            failures: [],
            keptReplacementFolders: [
              {
                worktreeId: keptRow.worktreeId,
                executionHostId: keptRow.executionHostId,
                displayName: keptRow.displayName
              }
            ]
          })
        }
        if (worktreeId === failedRow.worktreeId) {
          return Promise.resolve({
            removedIds: [],
            removedIdentities: [],
            failures: [
              {
                worktreeId: failedRow.worktreeId,
                executionHostId: failedRow.executionHostId,
                displayName: failedRow.displayName,
                message: 'Locked by Git'
              }
            ]
          })
        }
        retriedCalls += 1
        return retriedCalls === 1 ? stalePending.promise : retryPending.promise
      }
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([keptRow, failedRow, retriedRow]))
    await act(() => vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS))

    const failedIdentity = getWorkspaceCleanupCandidateIdentity(failedRow)
    expect(result.current.rowFailures[failedIdentity]?.message).toBe('Locked by Git')

    // Start a newer unverified retry for retriedRow while the older attempt is still pending.
    act(() => result.current.confirmUnverifiedRemoval(retriedRow))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(
      isWorkspaceCleanupRemovalBusy(retriedRow, useAppStore.getState().deleteStateByWorktreeId)
    ).toBe(true)

    // The stale first attempt settles as kept: must not clear the newer retry's busy state or real failures.
    stalePending.resolve({
      removedIds: [],
      removedIdentities: [],
      failures: [],
      keptReplacementFolders: [
        {
          worktreeId: retriedRow.worktreeId,
          executionHostId: retriedRow.executionHostId,
          displayName: retriedRow.displayName
        }
      ]
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(result.current.rowFailures[failedIdentity]?.message).toBe('Locked by Git')
    expect(
      isWorkspaceCleanupRemovalBusy(retriedRow, useAppStore.getState().deleteStateByWorktreeId)
    ).toBe(true)
    const run = useWorkspaceCleanupRunStore.getState().run!
    expect(run.rows.find((row) => row.candidate.worktreeId === retriedRow.worktreeId)?.status).toBe(
      'deleting'
    )
    expect(run.rows.find((row) => row.candidate.worktreeId === failedRow.worktreeId)?.status).toBe(
      'failed'
    )
    expect(run.rows.find((row) => row.candidate.worktreeId === keptRow.worktreeId)?.status).toBe(
      'kept'
    )
  })
})
