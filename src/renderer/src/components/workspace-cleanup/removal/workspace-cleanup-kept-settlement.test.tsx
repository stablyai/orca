// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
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
import { WorkspaceCleanupRunCardContent } from './run/WorkspaceCleanupRunCardContent'
import { orderWorkspaceCleanupRunRows } from './run/workspace-cleanup-run-step'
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
  it('settles a directly kept folder with truthful counts, keeps its scan record, and lets the minimized chip auto-dismiss', async () => {
    const kept = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/kept-direct',
      displayName: 'feat/kept-direct',
      path: '/repo/kept-direct'
    })
    useAppStore.setState({
      workspaceCleanupScan: { scannedAt: Date.now(), candidates: [kept], errors: [] },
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
    expect(useAppStore.getState().workspaceCleanupScan?.candidates).toEqual([kept])
    expect(run.rows.map((row) => row.status)).toEqual(['kept'])
    expect(run.rows[0].failure).toBeNull()
    expect(getWorkspaceCleanupRunPhase(run)).toBe('finished')
    expect(getWorkspaceCleanupRunCounts(run)).toEqual({
      total: 1,
      deleted: 0,
      kept: 1,
      failed: 0,
      settled: 1
    })

    const cardView = render(<WorkspaceCleanupRunCardContent run={run} onDismiss={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('Deleted 0 of 1 workspace')
    expect(screen.getByText('1 folder kept for new checkout')).toBeTruthy()
    cardView.unmount()

    act(() => useWorkspaceCleanupRunStore.getState().setMinimized(true))
    render(
      <TooltipProvider>
        <WorkspaceCleanupStatusChip />
      </TooltipProvider>
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Deleted 0 of 1 workspace · 1 folder kept for new checkout'
    )
    expect(
      screen.getByRole('button', {
        name: 'Deleted 0 of 1 workspace · 1 folder kept for new checkout'
      })
    ).toBeTruthy()
    expect(screen.getByText('0/1')).toBeTruthy()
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
      deleted: 1,
      kept: 1,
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

  it('orders failed before kept on mixed runs and keeps the minimized chip visible when failures exist', async () => {
    const deletedRows = ['d1', 'd2'].map((name) =>
      makeCandidate({
        executionHostId: 'local',
        worktreeId: `repo-1::/repo/${name}`,
        displayName: `feat/${name}`,
        path: `/repo/${name}`
      })
    )
    const keptRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/k1',
      displayName: 'feat/k1',
      path: '/repo/k1'
    })
    const failedRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/f1',
      displayName: 'feat/f1',
      path: '/repo/f1'
    })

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
        return Promise.resolve({
          removedIds: [worktreeId],
          removedIdentities: [`local\0${worktreeId}`],
          failures: []
        })
      }
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([...deletedRows, keptRow, failedRow]))
    await act(() => vi.advanceTimersByTimeAsync(0))

    const run = useWorkspaceCleanupRunStore.getState().run!
    expect(getWorkspaceCleanupRunPhase(run)).toBe('finished')
    expect(orderWorkspaceCleanupRunRows(run).map((row) => row.status)).toEqual([
      'failed',
      'kept',
      'deleted',
      'deleted'
    ])
    expect(getWorkspaceCleanupRunCounts(run)).toEqual({
      total: 4,
      deleted: 2,
      kept: 1,
      failed: 1,
      settled: 4
    })

    const cardView = render(<WorkspaceCleanupRunCardContent run={run} onDismiss={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('Deleted 2 of 4 workspaces')
    const failedLine = screen.getByText("1 couldn't be deleted.")
    const keptLine = screen.getByText('1 folder kept for new checkout')
    expect(
      Boolean(failedLine.compareDocumentPosition(keptLine) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true)
    cardView.unmount()

    act(() => useWorkspaceCleanupRunStore.getState().setMinimized(true))
    render(
      <TooltipProvider>
        <WorkspaceCleanupStatusChip />
      </TooltipProvider>
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Deleted 2 of 4 workspaces · 1 folder kept for new checkout'
    )
    expect(screen.getByText('2/4')).toBeTruthy()
    await act(() =>
      vi.advanceTimersByTimeAsync(
        WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS + WORKSPACE_CLEANUP_CHIP_FADE_MS
      )
    )
    expect(useWorkspaceCleanupRunStore.getState().run).not.toBeNull()
  })

  it('clears a kept row Browse deleting phase immediately while sibling rows are still running', async () => {
    const keptRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/kept-fast-first',
      displayName: 'feat/kept-fast',
      path: '/repo/kept-fast-first'
    })
    const siblingRow = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/sibling',
      displayName: 'feat/sibling-slow',
      path: '/repo/sibling'
    })
    const keptIdentity = getWorkspaceCleanupCandidateIdentity(keptRow)
    const siblingIdentity = getWorkspaceCleanupCandidateIdentity(siblingRow)
    const siblingPending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()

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
        return siblingPending.promise
      }
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmRemove([keptRow, siblingRow]))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(result.current.deletionPhaseByIdentity[keptIdentity]).toBeUndefined()
    expect(result.current.deletionPhaseByIdentity[siblingIdentity]).toBe('deleting')
    expect(
      isWorkspaceCleanupRemovalBusy(keptRow, useAppStore.getState().deleteStateByWorktreeId)
    ).toBe(false)

    siblingPending.resolve({
      removedIds: [siblingRow.worktreeId],
      removedIdentities: [siblingIdentity],
      failures: []
    })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(result.current.removalInFlight).toBe(false)
    expect(result.current.deletionPhaseByIdentity).toEqual({})
  })

  it('keeps an unverified retry kept phase cleared while snapshot prune finish is deferred and respects successor ownership', async () => {
    const row = makeCandidate({
      executionHostId: 'local',
      worktreeId: 'repo-1::/repo/unverified-kept',
      displayName: 'feat/unverified-kept',
      path: '/repo/unverified-kept'
    })
    const identity = getWorkspaceCleanupCandidateIdentity(row)
    const finishBatch = Promise.withResolvers<void>()
    vi.stubGlobal('api', {
      workspaceCleanup: {
        beginRemovalSnapshotPruneBatch: async () => {},
        recordRemovalSnapshotPrune: async () => {},
        finishRemovalSnapshotPruneBatch: () => finishBatch.promise
      }
    })
    const successorPending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    let callCount = 0
    useAppStore.setState({
      removeWorkspaceCleanupCandidates: () => {
        callCount += 1
        if (callCount === 1) {
          return Promise.resolve({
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
        }
        return successorPending.promise
      }
    })

    const { result } = renderHook(() =>
      useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
    )
    act(() => result.current.confirmUnverifiedRemoval(row))
    await act(() => vi.advanceTimersByTimeAsync(0))

    // Removal settled as kept, emitProgress ran in finally, and snapshotPruneBatch.finish is still pending.
    expect(result.current.deletionPhaseByIdentity[identity]).toBeUndefined()
    expect(isWorkspaceCleanupRemovalBusy(row, useAppStore.getState().deleteStateByWorktreeId)).toBe(
      false
    )

    // A successor attempt now takes ownership while the earlier attempt's finishBatch is still pending.
    act(() => result.current.confirmRemove([row]))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.deletionPhaseByIdentity[identity]).toBe('deleting')
    expect(isWorkspaceCleanupRemovalBusy(row, useAppStore.getState().deleteStateByWorktreeId)).toBe(
      true
    )

    // Resolving the older attempt's deferred finish must not clear the successor's phase or busy state.
    finishBatch.resolve()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.deletionPhaseByIdentity[identity]).toBe('deleting')
    expect(isWorkspaceCleanupRemovalBusy(row, useAppStore.getState().deleteStateByWorktreeId)).toBe(
      true
    )
  })
})
