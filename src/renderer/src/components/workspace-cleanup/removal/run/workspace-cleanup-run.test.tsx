// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { WorkspaceCleanupRunCard } from './WorkspaceCleanupRunCard'
import {
  WORKSPACE_CLEANUP_CHIP_FADE_MS,
  WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS,
  WorkspaceCleanupStatusChip
} from './WorkspaceCleanupStatusChip'
import {
  createWorkspaceCleanupRunReporter,
  WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS
} from './workspace-cleanup-run-reporter'
import {
  getWorkspaceCleanupRunCounts,
  getWorkspaceCleanupRunPhase,
  useWorkspaceCleanupRunStore,
  type WorkspaceCleanupRun
} from './workspace-cleanup-run-store'
import { orderWorkspaceCleanupRunRows } from './workspace-cleanup-run-step'
import { startWorkspaceCleanupBackgroundRemoval } from '../settlement/workspace-cleanup-background-removal'

const candidates = ['a', 'b', 'c'].map((name) =>
  makeCandidate({ worktreeId: `repo-1::/repo/${name}`, displayName: name })
)
const identity = (index: number): string => getWorkspaceCleanupCandidateIdentity(candidates[index])
const failure = (index: number, extra: { provisional?: boolean; message?: string } = {}) => ({
  worktreeId: candidates[index].worktreeId,
  displayName: candidates[index].displayName,
  message: extra.message ?? 'Busy',
  canDeleteAnyway: true,
  ...(extra.provisional ? { provisional: true } : {})
})
const result = (removed: number[], failures: ReturnType<typeof failure>[] = []) => ({
  removedIds: removed.map((index) => candidates[index].worktreeId),
  removedIdentities: removed.map(identity),
  failures
})
const HALF_CEILING = WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS / 2
const store = () => useWorkspaceCleanupRunStore.getState()
const run = (): WorkspaceCleanupRun => store().run!
const statuses = () => run().rows.map((row) => row.status)

beforeAll(async () => {
  await import('./WorkspaceCleanupRunCardContent')
})

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWorkspaceCleanupRunStore.setState({ run: null, minimized: false })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('workspace cleanup run', () => {
  it('finishes only when every row is terminal, with failures listed first', () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    act(() => {
      reporter.onRowStarted(candidates[0])
      reporter.onRowRemoved(candidates[0])
      reporter.onRowFailed(failure(1))
    })
    expect(getWorkspaceCleanupRunPhase(run())).toBe('running')
    act(() => reporter.onRowFailed(failure(2)))
    expect(getWorkspaceCleanupRunPhase(run())).toBe('finished')
    expect(getWorkspaceCleanupRunCounts(run())).toEqual({
      total: 3,
      deleted: 1,
      failed: 2,
      settled: 3
    })
    expect(orderWorkspaceCleanupRunRows(run()).map((row) => row.status)).toEqual([
      'failed',
      'failed',
      'deleted'
    ])
    expect(run().rows[1].failure?.canDeleteAnyway).toBe(true)
  })

  it('keeps the run open through a timeout, a post-batch retry timeout and the final settlement', () => {
    const reporter = createWorkspaceCleanupRunReporter(
      store().startRun([candidates[0], candidates[1]])
    )
    act(() => {
      reporter.onRowRemoved(candidates[1])
      reporter.onRowFailed(failure(0, { provisional: true }))
      reporter.onResult(result([1], [failure(0, { provisional: true })]))
    })
    expect(statuses()).toEqual(['provisional', 'deleted'])
    expect(getWorkspaceCleanupRunPhase(run())).toBe('running')
    // A late settlement that is itself provisional (post-batch retry timeout) changes nothing.
    act(() => reporter.onLateResult(result([], [failure(0, { provisional: true })])))
    expect(getWorkspaceCleanupRunPhase(run())).toBe('running')
    act(() => reporter.onLateResult(result([0])))
    expect(statuses()).toEqual(['deleted', 'deleted'])
    expect(getWorkspaceCleanupRunPhase(run())).toBe('finished')
  })

  it('gives up on a row that never settles after the ceiling', () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    act(() => reporter.onRowFailed(failure(0, { provisional: true })))
    act(() => {
      vi.advanceTimersByTime(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS)
    })
    expect(statuses()).toEqual(['failed'])
    expect(getWorkspaceCleanupRunPhase(run())).toBe('finished')
  })

  it('ignores settlements from a replaced or dismissed run', () => {
    const old = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    act(() => store().dismissRun())
    act(() => store().startRun([candidates[0]]))
    act(() => old.onLateResult(result([0])))
    expect(statuses()).toEqual(['waiting'])
    act(() => store().dismissRun())
    act(() => old.onRowFailed(failure(0)))
    expect(store().run).toBeNull()
  })

  it('joins a retry to the same run without letting the old attempt expire it', () => {
    const first = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    act(() => first.onRowFailed(failure(0, { provisional: true })))
    act(() => vi.advanceTimersByTime(HALF_CEILING))
    const started = store().beginRowRetry(candidates[0])
    expect(started.runId).toBe(run().id)
    expect(statuses()).toEqual(['deleting'])
    expect(getWorkspaceCleanupRunPhase(run())).toBe('running')

    const retry = createWorkspaceCleanupRunReporter(started)
    act(() => retry.onRowFailed(failure(0, { provisional: true })))
    // The first attempt's ceiling passes while the retry is still provisional.
    act(() => {
      vi.advanceTimersByTime(HALF_CEILING + 1)
      first.onLateResult(result([], [failure(0, { message: 'old' })]))
    })
    expect(statuses()).toEqual(['provisional'])
    act(() => retry.onLateResult(result([0])))
    expect(statuses()).toEqual(['deleted'])
  })

  it('does not let an earlier provisional timer expire an automatic retry of the same attempt', () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    // Skipped behind a timed-out child: provisional, with its own expiry timer.
    act(() => reporter.onRowFailed(failure(0, { provisional: true })))
    act(() => vi.advanceTimersByTime(HALF_CEILING))
    // The child settles and the ancestor is deleted automatically, then times out too.
    act(() => reporter.onRowStarted(candidates[0]))
    expect(statuses()).toEqual(['deleting'])
    act(() => reporter.onLateResult(result([], [failure(0, { provisional: true })])))
    act(() => vi.advanceTimersByTime(HALF_CEILING + 1))
    expect(statuses()).toEqual(['provisional'])
    // Only the newer operation's own ceiling gives up on it.
    act(() => vi.advanceTimersByTime(HALF_CEILING))
    expect(statuses()).toEqual(['failed'])
  })

  it('keeps an expired row failed when the batch repeats its timeout, without restarting the ceiling', () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    act(() => reporter.onRowFailed(failure(0, { provisional: true })))
    act(() => vi.advanceTimersByTime(HALF_CEILING))
    // The batch reports the same timeout again; the first ceiling still applies.
    act(() => reporter.onResult(result([], [failure(0, { provisional: true })])))
    act(() => vi.advanceTimersByTime(HALF_CEILING))
    expect(statuses()).toEqual(['failed'])
    act(() => reporter.onLateResult(result([], [failure(0, { provisional: true })])))
    expect(statuses()).toEqual(['failed'])
    // An authoritative success still lands.
    act(() => reporter.onLateResult(result([0])))
    expect(statuses()).toEqual(['deleted'])
  })

  it('keeps the definitive failure when a sibling retry publishes an older timeout', async () => {
    const rows = ['/repo/cafe\u0301', '/repo/café', '/repo/café/child'].map((path) =>
      makeCandidate({ worktreeId: `repo-1::${path}`, path })
    )
    const [first, second, child] = rows
    const removals = new Map(
      rows.map((row) => [row.worktreeId, Promise.withResolvers<WorkspaceCleanupRemoveResult>()])
    )
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(rows))
    const failureMessage = 'First parent workspace remained locked'
    const lateFailures: WorkspaceCleanupRemoveResult['failures'] = []
    const expectFirstFailure = () => {
      expect(run().rows[0]).toMatchObject({
        status: 'failed',
        failure: { message: failureMessage }
      })
    }
    const complete = (row: WorkspaceCleanupCandidate) => {
      removals.get(row.worktreeId)!.resolve({
        removedIds: [row.worktreeId],
        removedIdentities: [getWorkspaceCleanupCandidateIdentity(row)],
        failures: []
      })
    }

    startWorkspaceCleanupBackgroundRemoval({
      ...reporter,
      candidates: rows,
      removeCandidates: ([worktreeId]) => removals.get(worktreeId)!.promise,
      onProgress: () => {},
      onLateResult: (result) => {
        lateFailures.push(...result.failures)
        reporter.onLateResult(result)
      },
      removalTimeoutMs: 10,
      removalSettlementGraceMs: 5
    })
    await vi.advanceTimersByTimeAsync(15)
    expect(statuses()).toEqual(['provisional', 'provisional', 'provisional'])
    complete(child)
    await vi.advanceTimersByTimeAsync(15)
    expect(statuses()[1]).toBe('deleting')

    removals.get(first.worktreeId)!.reject(new Error(failureMessage))
    await vi.advanceTimersByTimeAsync(0)
    expectFirstFailure()
    complete(second)
    await vi.advanceTimersByTimeAsync(0)
    expectFirstFailure()
    expect(
      lateFailures
        .filter((entry) => entry.worktreeId === first.worktreeId)
        .map((entry) => entry.message)
    ).toEqual([failureMessage])
    await vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS)
    expectFirstFailure()

    reporter.onRowStarted(first)
    reporter.onRowFailed({
      worktreeId: first.worktreeId,
      displayName: first.displayName,
      provisional: true,
      message: 'New retry timed out'
    })
    expect(statuses()[0]).toBe('provisional')
  })

  it('keeps a retried row when the original batch errors afterwards', () => {
    const first = createWorkspaceCleanupRunReporter(store().startRun([candidates[0]]))
    act(() => first.onRowFailed(failure(0)))
    act(() => {
      store().beginRowRetry(candidates[0])
    })
    act(() => first.onError(new Error('late')))
    expect(statuses()).toEqual(['deleting'])
  })

  it('fails only the batch rows that never reported', () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    const [a, b] = [candidates[0], candidates[1]]
    const partial = createWorkspaceCleanupRunReporter({
      runId: run().id,
      attempts: new Map([[identity(0), 1]])
    })
    act(() => {
      reporter.onRowStarted(b)
      partial.onResult(result([]))
    })
    expect(statuses()).toEqual(['failed', 'deleting', 'waiting'])
    expect(a).toBeDefined()
  })

  it('causes zero extra store notifications when completion replays identical failures', () => {
    const batch = Array.from({ length: 20 }, (_, index) =>
      makeCandidate({ worktreeId: `repo-1::/repo/row-${index}`, displayName: `row-${index}` })
    )
    const makeRowFailure = (index: number) => ({
      worktreeId: batch[index].worktreeId,
      displayName: batch[index].displayName,
      message: `Locked ${index}`,
      canDeleteAnyway: index % 2 === 0
    })
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(batch))
    act(() => {
      for (let i = 0; i < 5; i += 1) {
        reporter.onRowRemoved(batch[i])
      }
      for (let i = 5; i < batch.length; i += 1) {
        reporter.onRowFailed(makeRowFailure(i))
      }
    })

    const runBefore = store().run
    let notifications = 0
    const unsubscribe = useWorkspaceCleanupRunStore.subscribe(() => {
      notifications += 1
    })
    try {
      act(() => {
        reporter.onResult({
          removedIds: batch.slice(0, 5).map((entry) => entry.worktreeId),
          removedIdentities: batch.slice(0, 5).map(getWorkspaceCleanupCandidateIdentity),
          failures: batch.slice(5).map((_, offset) => makeRowFailure(offset + 5))
        })
      })
    } finally {
      unsubscribe()
    }

    expect(notifications).toBe(0)
    expect(store().run).toBe(runBefore)
  })

  it('publishes one store notification when completion replay updates multiple failures', () => {
    const batch = Array.from({ length: 20 }, (_, index) =>
      makeCandidate({ worktreeId: `repo-1::/repo/row-${index}`, displayName: `row-${index}` })
    )
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(batch))
    act(() => {
      for (let i = 0; i < 5; i += 1) {
        reporter.onRowRemoved(batch[i])
      }
      for (let i = 5; i < batch.length; i += 1) {
        reporter.onRowFailed({
          worktreeId: batch[i].worktreeId,
          displayName: batch[i].displayName,
          message: 'Busy',
          canDeleteAnyway: true
        })
      }
    })

    let notifications = 0
    const unsubscribe = useWorkspaceCleanupRunStore.subscribe(() => {
      notifications += 1
    })
    try {
      act(() => {
        reporter.onResult({
          removedIds: batch.slice(0, 5).map((entry) => entry.worktreeId),
          removedIdentities: batch.slice(0, 5).map(getWorkspaceCleanupCandidateIdentity),
          failures: batch.slice(5).map((entry, offset) => ({
            worktreeId: entry.worktreeId,
            displayName: entry.displayName,
            message: `Updated reason ${offset}`,
            canDeleteAnyway: false
          }))
        })
      })
    } finally {
      unsubscribe()
    }

    expect(notifications).toBe(1)
    expect(getWorkspaceCleanupRunCounts(run())).toEqual({
      total: 20,
      deleted: 5,
      failed: 15,
      settled: 20
    })
    expect(run().rows[5].failure).toEqual({
      worktreeId: batch[5].worktreeId,
      displayName: batch[5].displayName,
      message: 'Updated reason 0',
      canDeleteAnyway: false
    })
  })

  it('scales completion replay visits with N + K rather than K * N', () => {
    const measureReplay = (rowCount: number, failureCount: number, changeReason: boolean) => {
      const batch = Array.from({ length: rowCount }, (_, index) =>
        makeCandidate({
          worktreeId: `repo-1::/repo/scale-${rowCount}-${index}`,
          displayName: `scale-${index}`
        })
      )
      const reporter = createWorkspaceCleanupRunReporter(store().startRun(batch))
      const deletedCount = rowCount - failureCount
      act(() => {
        for (let i = 0; i < deletedCount; i += 1) {
          reporter.onRowRemoved(batch[i])
        }
        for (let i = deletedCount; i < rowCount; i += 1) {
          reporter.onRowFailed({
            worktreeId: batch[i].worktreeId,
            displayName: batch[i].displayName,
            message: 'Initial failure'
          })
        }
      })

      let rowVisits = 0
      let failureVisits = 0
      const currentRun = store().run!
      const countedRows = currentRun.rows.map(
        (entry) =>
          new Proxy(entry, {
            get(target, prop, receiver) {
              if (prop === 'identity') {
                rowVisits += 1
              }
              return Reflect.get(target, prop, receiver)
            }
          })
      )
      useWorkspaceCleanupRunStore.setState({ run: { ...currentRun, rows: countedRows } })

      const replayFailures = batch.slice(deletedCount).map((entry) => ({
        worktreeId: entry.worktreeId,
        displayName: entry.displayName,
        message: changeReason ? 'Updated failure' : 'Initial failure'
      }))
      const countedFailures = new Proxy(replayFailures, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            failureVisits += 1
          }
          return Reflect.get(target, prop, receiver)
        }
      })

      let notifications = 0
      const unsubscribe = useWorkspaceCleanupRunStore.subscribe(() => {
        notifications += 1
      })
      try {
        act(() => {
          reporter.onResult({
            removedIds: batch.slice(0, deletedCount).map((entry) => entry.worktreeId),
            removedIdentities: batch
              .slice(0, deletedCount)
              .map(getWorkspaceCleanupCandidateIdentity),
            failures: countedFailures
          })
        })
      } finally {
        unsubscribe()
      }

      return { rowVisits, failureVisits, totalVisits: rowVisits + failureVisits, notifications }
    }

    const smallIdentical = measureReplay(50, 50, false)
    const largeIdentical = measureReplay(500, 500, false)
    expect(smallIdentical).toEqual({
      rowVisits: 50,
      failureVisits: 50,
      totalVisits: 100,
      notifications: 0
    })
    expect(largeIdentical).toEqual({
      rowVisits: 500,
      failureVisits: 500,
      totalVisits: 1000,
      notifications: 0
    })

    const smallChanged = measureReplay(50, 50, true)
    const largeChanged = measureReplay(500, 500, true)
    expect(smallChanged).toEqual({
      rowVisits: 100,
      failureVisits: 50,
      totalVisits: 150,
      notifications: 1
    })
    expect(largeChanged).toEqual({
      rowVisits: 1000,
      failureVisits: 500,
      totalVisits: 1500,
      notifications: 1
    })
  })
})

describe('WorkspaceCleanupRunCard', () => {
  it('shows nothing without a run and steps aside while the dialog is open', () => {
    const { container } = render(<WorkspaceCleanupRunCard />)
    expect(container.firstChild).toBeNull()
    act(() => {
      store().startRun(candidates)
      useAppStore.setState({ activeModal: 'workspace-cleanup' })
    })
    expect(container.firstChild).toBeNull()
  })

  it('has Minimize and Show (no Dismiss) while running, and its status line does not tick', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    await act(async () => {
      render(<WorkspaceCleanupRunCard />)
    })
    expect(screen.getByRole('button', { name: 'Minimize' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    const before = screen.getByRole('status').textContent
    act(() => reporter.onRowRemoved(candidates[0]))
    expect(screen.getByRole('status').textContent).toBe(before)
  })

  it('shows the status-bar chip for the whole run and toggles the card via chip, button, or Escape', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    await act(async () => {
      render(
        <TooltipProvider>
          <WorkspaceCleanupRunCard />
          <WorkspaceCleanupStatusChip />
        </TooltipProvider>
      )
    })
    // Chip is visible and pressed while the card is expanded, with a single live status region.
    const expandedChip = screen.getByRole('button', { name: 'Deleting workspaces 0/3' })
    expect(expandedChip.textContent).toBe('0/3')
    expect(expandedChip.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByRole('status')).toHaveLength(1)

    // Clicking the chip while expanded minimizes the card and clears its pressed state.
    fireEvent.click(expandedChip)
    expect(store().minimized).toBe(true)
    expect(screen.queryByRole('group')).toBeNull()
    const minimizedChip = screen.getByRole('button', { name: 'Deleting workspaces 0/3' })
    expect(minimizedChip.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getAllByRole('status')).toHaveLength(1)

    // Minimized state persists across progress updates.
    act(() => reporter.onRowRemoved(candidates[0]))
    expect(store().minimized).toBe(true)
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.getByRole('button', { name: 'Deleting workspaces 1/3' }).textContent).toBe('1/3')

    // Clicking the chip while minimized restores the card and keeps the chip visible as pressed.
    fireEvent.click(screen.getByRole('button', { name: 'Deleting workspaces 1/3' }))
    expect(store().minimized).toBe(false)
    expect(screen.getByRole('group')).toBeTruthy()
    const restoredChip = screen.getByRole('button', { name: 'Deleting workspaces 1/3' })
    expect(restoredChip.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByRole('status')).toHaveLength(1)

    // Card Minimize button minimizes the card and updates the chip's pressed state.
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }))
    expect(store().minimized).toBe(true)
    expect(screen.queryByRole('group')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Deleting workspaces 1/3' }).getAttribute('aria-pressed')
    ).toBe('false')

    // Restore again to verify Escape scoping.
    fireEvent.click(screen.getByRole('button', { name: 'Deleting workspaces 1/3' }))
    expect(store().minimized).toBe(false)

    // Escape outside the card (e.g. window / terminal / editor) does not minimize.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(store().minimized).toBe(false)

    // Escape inside the card minimizes.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Show' }), { key: 'Escape' })
    expect(store().minimized).toBe(true)
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('hides Minimize and keeps the card visible when the status bar is hidden', async () => {
    store().startRun(candidates)
    useAppStore.setState({ statusBarVisible: false })
    await act(async () => {
      render(<WorkspaceCleanupRunCard />)
    })
    expect(screen.queryByRole('button', { name: 'Minimize' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Show' })).toBeTruthy()

    // Escape inside the card does nothing when there is no status bar to restore from.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Show' }), { key: 'Escape' })
    expect(store().minimized).toBe(false)
    expect(screen.getByRole('group')).toBeTruthy()

    // If minimized while the status bar was visible and the bar is then hidden, the card re-appears.
    act(() => {
      useAppStore.setState({ statusBarVisible: true })
      store().setMinimized(true)
    })
    expect(screen.queryByRole('group')).toBeNull()
    act(() => {
      useAppStore.setState({ statusBarVisible: false })
    })
    expect(screen.getByRole('group')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Minimize' })).toBeNull()
  })

  it('announces finish via live region and fades the minimized chip after ~3s on clean finish', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    await act(async () => {
      render(
        <TooltipProvider>
          <WorkspaceCleanupRunCard />
          <WorkspaceCleanupStatusChip />
        </TooltipProvider>
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }))
    expect(screen.getByRole('status').textContent).toBe('Deleting workspaces')
    act(() => {
      reporter.onResult(result([0, 1, 2]))
    })
    expect(screen.getByRole('status').textContent).toBe('Deleted 3 of 3 workspaces')
    const chip = screen.getByRole('button', { name: 'Deleted 3 of 3 workspaces' })
    expect(chip.hasAttribute('data-fading')).toBe(false)

    act(() => {
      vi.advanceTimersByTime(WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS)
    })
    expect(chip.hasAttribute('data-fading')).toBe(true)

    act(() => {
      vi.advanceTimersByTime(WORKSPACE_CLEANUP_CHIP_FADE_MS)
    })
    expect(store().run).toBeNull()
    expect(screen.queryByRole('button', { name: 'Deleted 3 of 3 workspaces' })).toBeNull()
  })

  it('does not auto-dismiss a clean finish while the card is expanded, and restores cancel pending fade', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    await act(async () => {
      render(
        <TooltipProvider>
          <WorkspaceCleanupRunCard />
          <WorkspaceCleanupStatusChip />
        </TooltipProvider>
      )
    })
    act(() => {
      reporter.onResult(result([0, 1, 2]))
    })
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByRole('status').textContent).toBe('Deleted 3 of 3 workspaces')
    act(() => {
      vi.advanceTimersByTime(
        WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS + WORKSPACE_CLEANUP_CHIP_FADE_MS + 1000
      )
    })
    expect(store().run).not.toBeNull()
    expect(screen.getByRole('group')).toBeTruthy()
    const chip = screen.getByRole('button', { name: 'Deleted 3 of 3 workspaces' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.hasAttribute('data-fading')).toBe(false)

    // Minimizing via the chip starts the finish hold+fade; restoring before dismissal cancels it.
    fireEvent.click(chip)
    expect(screen.queryByRole('group')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS)
    })
    expect(chip.hasAttribute('data-fading')).toBe(true)
    fireEvent.click(chip)
    expect(screen.getByRole('group')).toBeTruthy()
    expect(chip.hasAttribute('data-fading')).toBe(false)
    act(() => {
      vi.advanceTimersByTime(WORKSPACE_CLEANUP_CHIP_FADE_MS + 1000)
    })
    expect(store().run).not.toBeNull()
  })

  it('keeps the minimized chip visible when the run finishes with failures', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    await act(async () => {
      render(
        <TooltipProvider>
          <WorkspaceCleanupRunCard />
          <WorkspaceCleanupStatusChip />
        </TooltipProvider>
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }))
    act(() => {
      reporter.onResult(result([0, 1], [failure(2)]))
    })
    act(() => {
      vi.advanceTimersByTime(
        WORKSPACE_CLEANUP_CHIP_FINISH_HOLD_MS + WORKSPACE_CLEANUP_CHIP_FADE_MS + 1000
      )
    })
    expect(store().run).not.toBeNull()
    const chip = screen.getByRole('button', { name: 'Deleted 2 of 3 workspaces' })
    expect(chip.hasAttribute('data-fading')).toBe(false)
    fireEvent.click(chip)
    expect(screen.getByRole('group')).toBeTruthy()
  })

  it('stays when finished until dismissed; Show reopens the dialog on the run', async () => {
    const reporter = createWorkspaceCleanupRunReporter(store().startRun(candidates))
    act(() => {
      reporter.onResult(result([0, 1], [failure(2)]))
    })
    await act(async () => {
      render(<WorkspaceCleanupRunCard />)
    })
    fireEvent.click(screen.getAllByRole('button')[1])
    expect(useAppStore.getState().activeModal).toBe('workspace-cleanup')
    expect(useAppStore.getState().modalData.workspaceCleanupView).toBe('run')

    act(() => useAppStore.setState({ activeModal: 'none' }))
    fireEvent.click(screen.getAllByRole('button')[0])
    expect(store().run).toBeNull()
  })
})
