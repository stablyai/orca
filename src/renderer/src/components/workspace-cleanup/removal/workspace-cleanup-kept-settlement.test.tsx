// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { makeFacetCandidate as makeCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { useWorkspaceCleanupRemoval } from './use-workspace-cleanup-removal'
import { WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS } from './run/workspace-cleanup-run-reporter'
import {
  getWorkspaceCleanupRunCounts,
  getWorkspaceCleanupRunPhase,
  useWorkspaceCleanupRunStore
} from './run/workspace-cleanup-run-store'
import {
  WORKSPACE_CLEANUP_CHIP_FADE_MS,
  WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS,
  WorkspaceCleanupStatusChip
} from './run/WorkspaceCleanupStatusChip'
import { isWorkspaceCleanupRemovalBusy } from './workspace-cleanup-removal-candidates'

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
  it('settles a directly kept folder as terminal kept and lets the minimized chip auto-dismiss', async () => {
    const kept = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/kept-direct',
      displayName: 'feat/kept-direct',
      path: '/repo/kept-direct'
    })
    useAppStore.setState({
      removeWorkspaceCleanupCandidates: () =>
        Promise.resolve({
          removedIds: [],
          removedIdentities: [],
          failures: [],
          keptReplacementFolders: [
            {
              worktreeId: kept.worktreeId,
              executionHostId: kept.executionHostId,
              displayName: kept.displayName
            }
          ]
        })
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([kept]))
    await act(() => vi.advanceTimersByTimeAsync(0))

    const run = useWorkspaceCleanupRunStore.getState().run!
    expect(run.rows.map((row) => row.status)).toEqual(['kept'])
    expect(run.rows[0].failure).toBeNull()
    expect(getWorkspaceCleanupRunPhase(run)).toBe('finished')
    expect(getWorkspaceCleanupRunCounts(run)).toEqual({
      total: 1,
      deleted: 1,
      failed: 0,
      settled: 1
    })

    act(() => useWorkspaceCleanupRunStore.getState().setMinimized(true))
    render(
      <TooltipProvider>
        <WorkspaceCleanupStatusChip />
      </TooltipProvider>
    )
    await act(() =>
      vi.advanceTimersByTimeAsync(
        WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS + WORKSPACE_CLEANUP_CHIP_FADE_MS
      )
    )
    expect(useWorkspaceCleanupRunStore.getState().run).toBeNull()
  })

  it('settles a timed-out row as kept on late result, cancels expiry, and clears Browse provisional failure', async () => {
    const row = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/late-kept',
      displayName: 'feat/late-kept',
      path: '/repo/late-kept'
    })
    const identity = getWorkspaceCleanupCandidateIdentity(row)
    const pending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    useAppStore.setState({
      removeWorkspaceCleanupCandidates: () => pending.promise
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([row]))
    await act(() => vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS))

    // Aggregate batch settled with provisional timeout failure visible in Browse and Run.
    expect(result.current.rowFailures[identity]?.provisional).toBe(true)
    expect(useWorkspaceCleanupRunStore.getState().run?.rows[0]?.status).toBe('provisional')

    pending.resolve({
      removedIds: [],
      removedIdentities: [],
      failures: [],
      keptReplacementFolders: [
        {
          worktreeId: row.worktreeId,
          executionHostId: row.executionHostId,
          displayName: row.displayName
        }
      ]
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(result.current.rowFailures[identity]).toBeUndefined()
    const runAfterLate = useWorkspaceCleanupRunStore.getState().run!
    expect(runAfterLate.rows[0]?.status).toBe('kept')
    expect(getWorkspaceCleanupRunPhase(runAfterLate)).toBe('finished')

    // Advancing past the 5-minute provisional ceiling must never turn a kept row into "Couldn't confirm".
    await act(() => vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS))
    expect(useWorkspaceCleanupRunStore.getState().run?.rows[0]?.status).toBe('kept')
    expect(useWorkspaceCleanupRunStore.getState().run?.rows[0]?.failure).toBeNull()
  })

  it('finishes the run when a post-batch ancestor retry returns kept', async () => {
    const parent = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/parent',
      displayName: 'feat/parent',
      path: '/repo/parent'
    })
    const child = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/parent/child',
      displayName: 'feat/child',
      path: '/repo/parent/child'
    })
    const childPending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    useAppStore.setState({
      removeWorkspaceCleanupCandidates: ([worktreeId]) => {
        if (worktreeId === child.worktreeId) {
          return childPending.promise
        }
        return Promise.resolve({
          removedIds: [],
          removedIdentities: [],
          failures: [],
          keptReplacementFolders: [
            {
              worktreeId: parent.worktreeId,
              executionHostId: parent.executionHostId,
              displayName: parent.displayName
            }
          ]
        })
      }
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([parent, child]))
    await act(() => vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS))
    expect(getWorkspaceCleanupRunPhase(useWorkspaceCleanupRunStore.getState().run!)).toBe('running')

    childPending.resolve({
      removedIds: [child.worktreeId],
      removedIdentities: [getWorkspaceCleanupCandidateIdentity(child)],
      failures: []
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    const run = useWorkspaceCleanupRunStore.getState().run!
    const statusById = Object.fromEntries(
      run.rows.map((row) => [row.candidate.worktreeId, row.status])
    )
    expect(statusById).toEqual({
      [parent.worktreeId]: 'kept',
      [child.worktreeId]: 'deleted'
    })
    expect(getWorkspaceCleanupRunPhase(run)).toBe('finished')
    expect(getWorkspaceCleanupRunCounts(run)).toEqual({
      total: 2,
      deleted: 2,
      failed: 0,
      settled: 2
    })
  })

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
