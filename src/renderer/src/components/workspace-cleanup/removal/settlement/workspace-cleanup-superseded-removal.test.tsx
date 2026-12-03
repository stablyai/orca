// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { NO_REMOVAL_FAILURE_AFFORDANCES } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import {
  createWorkspaceCleanupRunReporter,
  WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS
} from '../run/workspace-cleanup-run-reporter'
import { useWorkspaceCleanupRunStore } from '../run/workspace-cleanup-run-store'
import { startWorkspaceCleanupBackgroundRemoval } from './workspace-cleanup-background-removal'

const toastMock = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

const TIMEOUT_MS = 10
const GRACE_MS = 5
const UNRESOLVED_AFTER_MS = TIMEOUT_MS + GRACE_MS
// Two rows held to this deadline keep a batch open past the provisional ceiling.
const SLOW_TIMEOUT_MS = 3 * 60_000
const NOW = 1_700_000_000_000

type RemoveWorktree = ReturnType<typeof useAppStore.getState>['removeWorktree']
type RemoveWorktreeReply = Awaited<ReturnType<RemoveWorktree>>

const REMOVED: RemoveWorktreeReply = { ok: true }
// What removeWorktree returns when a newer attempt owns the row (pinned in worktree-removal-provenance.test.ts).
const SUPERSEDED: RemoveWorktreeReply = {
  ok: false,
  error: 'Refusing to remove worktree with running agent sessions',
  failure: NO_REMOVAL_FAILURE_AFFORDANCES,
  superseded: true
}

const row = (path: string): WorkspaceCleanupCandidate =>
  makeCandidate({
    worktreeId: `repo-1::${path}`,
    path,
    displayName: path,
    executionHostId: 'local'
  })
const runRow = (candidate: WorkspaceCleanupCandidate) =>
  useWorkspaceCleanupRunStore
    .getState()
    .run?.rows.find((entry) => entry.identity === getWorkspaceCleanupCandidateIdentity(candidate))

/** Runs the real cleanup chain: slice removal → batch runner → run reporter → run store. Only removeWorktree is held. */
function startRemoval(
  rows: WorkspaceCleanupCandidate[],
  { removalTimeoutMs = TIMEOUT_MS }: { removalTimeoutMs?: number } = {}
) {
  const pending = new Map<string, PromiseWithResolvers<RemoveWorktreeReply>>()
  const dispatched: string[] = []
  useAppStore.setState({
    removeWorktree: (target) => {
      dispatched.push(target.id)
      const reply = Promise.withResolvers<RemoveWorktreeReply>()
      pending.set(target.id, reply)
      return reply.promise
    }
  })
  vi.stubGlobal('api', {
    workspaceCleanup: {
      scan: async ({ worktreeIds }: { worktreeIds: string[] }) => ({
        scannedAt: NOW,
        candidates: rows.filter((entry) => worktreeIds.includes(entry.worktreeId)),
        errors: []
      }),
      dismiss: async () => {}
    }
  })
  const removedRows: string[] = []
  const reporter = createWorkspaceCleanupRunReporter(
    useWorkspaceCleanupRunStore.getState().startRun(rows)
  )
  startWorkspaceCleanupBackgroundRemoval({
    ...reporter,
    onRowRemoved: (candidate) => {
      removedRows.push(candidate.worktreeId)
      reporter.onRowRemoved(candidate)
    },
    candidates: rows,
    removeCandidates: (ids, options) =>
      useAppStore.getState().removeWorkspaceCleanupCandidates(ids, options),
    onProgress: () => {},
    removalTimeoutMs,
    removalSettlementGraceMs: GRACE_MS
  })
  const settle = async (
    candidate: WorkspaceCleanupCandidate,
    reply: RemoveWorktreeReply
  ): Promise<void> => {
    // Flush the slice's preflight without moving the clock; vi.waitFor would advance past the timeout.
    for (let flush = 0; flush < 50 && !pending.has(candidate.worktreeId); flush += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    pending.get(candidate.worktreeId)!.resolve(reply)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { dispatched, removedRows, settle }
}

/** The superseded row ends without an error, and the provisional ceiling cannot add one later. */
async function expectSilentlySettled(candidate: WorkspaceCleanupCandidate): Promise<void> {
  expect(runRow(candidate)).toMatchObject({ status: 'failed', failure: null })
  await vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS + UNRESOLVED_AFTER_MS)
  expect(runRow(candidate)).toMatchObject({ status: 'failed', failure: null })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWorkspaceCleanupRunStore.setState({ run: null })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('workspace cleanup: a superseded row is not removal evidence', () => {
  const parent = row('/repo/parent')
  const child = row('/repo/parent/child')

  it('keeps the eligible parent when the child is superseded in the batch', async () => {
    const removal = startRemoval([child, parent])
    await removal.settle(child, SUPERSEDED)

    expect(removal.dispatched).toEqual([child.worktreeId])
    expect(removal.removedRows).toEqual([])
    expect(runRow(parent)?.status).toBe('failed')
    await expectSilentlySettled(child)
  })

  it('settles a child that resolves superseded after timing out inside the batch', async () => {
    // Shorter paths run after the parent skip and hold the batch open past the provisional ceiling.
    const first = row('/a')
    const second = row('/b')
    const removal = startRemoval([child, parent, first, second], {
      removalTimeoutMs: SLOW_TIMEOUT_MS
    })
    await vi.advanceTimersByTimeAsync(SLOW_TIMEOUT_MS + GRACE_MS)
    expect(runRow(child)?.status).toBe('provisional')
    expect(runRow(parent)?.status).toBe('provisional')

    await removal.settle(child, SUPERSEDED)
    // Settled when the reply lands, not when the batch reports.
    expect(runRow(child)).toMatchObject({ status: 'failed', failure: null })

    // The child's ceiling passes while `first` has timed out and `second` is still deleting.
    await vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS + GRACE_MS)
    expect(removal.dispatched).toEqual([child.worktreeId, first.worktreeId, second.worktreeId])
    expect(runRow(first)?.status).toBe('provisional')
    expect(runRow(second)?.status).toBe('deleting')
    expect(runRow(child)).toMatchObject({ status: 'failed', failure: null })

    await removal.settle(second, REMOVED)
    await removal.settle(first, REMOVED)

    expect(removal.removedRows).toEqual([second.worktreeId])
    expect(runRow(first)?.status).toBe('deleted')
    expect(runRow(second)?.status).toBe('deleted')
    expect(runRow(parent)?.status).toBe('failed')
    await expectSilentlySettled(child)
  })

  it('settles a child that resolves superseded after the batch reported', async () => {
    const removal = startRemoval([child, parent])
    await vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS)
    expect(runRow(child)?.status).toBe('provisional')

    await removal.settle(child, SUPERSEDED)

    expect(removal.dispatched).toEqual([child.worktreeId])
    expect(removal.removedRows).toEqual([])
    // Only the parent's skip toasts; the superseded child adds no error of its own.
    for (const [, options] of toastMock.error.mock.calls) {
      expect(options.description).toMatch(/^Skipped because a nested workspace/)
    }
    await expectSilentlySettled(child)
  })

  it('clears the expired wait error when the superseded reply lands after the ceiling', async () => {
    const removal = startRemoval([child, parent])
    await vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS)
    await vi.advanceTimersByTimeAsync(WORKSPACE_CLEANUP_PROVISIONAL_CEILING_MS)
    expect(runRow(child)).toMatchObject({
      status: 'failed',
      failure: { message: "Couldn't confirm this was deleted. Refresh to check." }
    })

    await removal.settle(child, SUPERSEDED)

    expect(removal.removedRows).toEqual([])
    expect(runRow(parent)?.status).toBe('failed')
    await expectSilentlySettled(child)
  })

  it('keeps the outer workspace blocked when a retried middle one is superseded', async () => {
    const outer = row('/repo/outer')
    const middle = row('/repo/outer/middle')
    const inner = row('/repo/outer/middle/inner')
    const removal = startRemoval([inner, middle, outer])
    // The inner row times out, both ancestors skip behind it, and the batch reports.
    await vi.advanceTimersByTimeAsync(UNRESOLVED_AFTER_MS)
    expect(runRow(middle)?.status).toBe('provisional')
    expect(runRow(outer)?.status).toBe('provisional')

    // The inner removal lands, so the post-batch retry deletes the middle row, which is superseded.
    await removal.settle(inner, REMOVED)
    expect(runRow(middle)?.status).toBe('deleting')
    await removal.settle(middle, SUPERSEDED)

    expect(removal.dispatched).toEqual([inner.worktreeId, middle.worktreeId])
    expect(runRow(inner)?.status).toBe('deleted')
    expect(runRow(middle)?.status).not.toBe('deleted')
    expect(runRow(outer)?.status).toBe('failed')
    await expectSilentlySettled(middle)
    expect(removal.dispatched).toEqual([inner.worktreeId, middle.worktreeId])
  })
})
