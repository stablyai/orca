import { expect, it, vi } from 'vitest'
import type { SourceControlBulkOperation } from '../commit/use-bulk-actions'
import { runCreatePrIntentBranchPrep } from './create-pr-intent-branch-prep'
import { createCreatePrIntentRunSnapshot } from './create-pr-intent-run-snapshot'

type PrepInput = Parameters<typeof runCreatePrIntentBranchPrep>[0]

const mocks = vi.hoisted(() => ({ bulkStage: vi.fn() }))

vi.mock('@/runtime/source-control/git/runtime-git-working-tree-client', () => ({
  bulkStageRuntimeGitPaths: mocks.bulkStage
}))

const noopBulkOperation: SourceControlBulkOperation = {
  begin: () => 1,
  finish: () => {},
  clearSelection: () => {}
}

function trackedBulkOperation() {
  let current = 0
  let busy = false
  let selectionClears = 0
  const operation: SourceControlBulkOperation = {
    begin: () => {
      const token = ++current
      busy = true
      return token
    },
    finish: (token) => {
      if (current === token) {
        busy = false
      }
    },
    clearSelection: (token) => {
      if (current === token) {
        selectionClears += 1
      }
    }
  }
  return {
    operation,
    get busy() {
      return busy
    },
    get selectionClears() {
      return selectionClears
    },
    switchWorktree() {
      current += 1
      busy = false
    }
  }
}

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function taskReviewSnapshot(
  didHitLimit = false,
  bulkOperation: SourceControlBulkOperation = noopBulkOperation
) {
  let first = true
  return createCreatePrIntentRunSnapshot({
    initialHead: 'old',
    initialEntries: [
      { area: 'staged', status: 'modified', path: 'a', indexOid: 'a1' },
      { area: 'untracked', status: 'untracked', path: 'c' }
    ],
    initialUpstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 },
    operationTarget: { worktreeId: 'wt', worktreePath: '/repo', target: { kind: 'local' } },
    memberProof: { token: 'reviewed', refresh: async () => 'new' },
    runIsCurrent: () => true,
    bulkOperation,
    token: {
      repoId: 'repo',
      worktreeId: 'wt',
      worktreePath: '/repo',
      branch: 'topic',
      provider: 'github',
      pinnedCopy: null,
      startedAt: 0
    },
    refreshGitStatusForCreatePrIntent: async () => {
      const before = first
      first = false
      return {
        status: {
          didHitLimit,
          head: before ? 'old' : 'new',
          branch: 'refs/heads/topic',
          conflictOperation: 'unknown' as const,
          entries: [
            {
              area: 'staged' as const,
              status: 'modified' as const,
              path: 'a',
              indexOid: before ? 'a1' : 'b2'
            },
            { area: 'untracked' as const, status: 'untracked' as const, path: 'c' }
          ]
        },
        upstreamStatus: { hasUpstream: true, ahead: 0, behind: before ? 1 : 0 }
      }
    }
  })
}

it('refuses a truncated task index even when every visible entry matches the review', async () => {
  await expect(taskReviewSnapshot(true).refreshIntentSnapshot()).rejects.toThrow()
})

it('rejects a replaced staged blob across a task fast-forward before auto-staging another file', async () => {
  const snapshot = taskReviewSnapshot()
  await expect(snapshot.refreshIntentSnapshot()).resolves.toBe(true)
  await expect(snapshot.refreshIntentSnapshot('fast-forward')).rejects.toThrow(/changed/)
})

it('stops before staging when the fast-forward left the local edits in the stash', async () => {
  const runRemoteAction = vi.fn(async () => ({ status: 'ok' as const, autostashConflict: true }))
  const stageLatestIntentPaths = vi.fn(async () => true)
  const handleCommit = vi.fn(async () => true)
  const notices: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; only fields this step reads are stubbed.
  const input = {
    generateCommitMessageForCreatePrIntent: vi.fn(),
    handleCommit,
    operationStore: { getState: () => ({ draft: 'message' }) },
    operationTarget: { worktreeId: 'wt', worktreePath: '/repo/wt' },
    runRemoteAction,
    setCreatePrIntentNotice: (notice: unknown) => notices.push(notice),
    snapshot: {
      abortIfStale: () => false,
      refreshIntentSnapshot: vi.fn(async () => true),
      stageLatestIntentPaths,
      entries: [],
      upstreamStatus: { hasUpstream: true, ahead: 0, behind: 1 }
    },
    token: { branch: 'topic', baseRef: 'origin/main' },
    updateCommitDraft: vi.fn()
  } as unknown as PrepInput

  await expect(runCreatePrIntentBranchPrep(input)).resolves.toBe(false)

  expect(runRemoteAction).toHaveBeenCalledWith('fast_forward', expect.anything())
  expect(stageLatestIntentPaths).not.toHaveBeenCalled()
  expect(handleCommit).not.toHaveBeenCalled()
  expect(notices.at(-1)).toMatchObject({ tone: 'destructive' })
})

it.each(['resolve', 'reject'] as const)(
  'keeps a newer bulk operation busy when an older stage settles late (%s)',
  async (outcome) => {
    mocks.bulkStage.mockReset()
    const stage = deferred()
    mocks.bulkStage.mockImplementationOnce(() => stage.promise)
    const tracker = trackedBulkOperation()
    const snapshot = taskReviewSnapshot(false, tracker.operation)

    const pending = snapshot.stageLatestIntentPaths()
    expect(tracker.busy).toBe(true)
    tracker.operation.begin()
    expect(tracker.busy).toBe(true)

    if (outcome === 'resolve') {
      stage.resolve()
      await expect(pending).resolves.toBe(true)
    } else {
      stage.reject(new Error('git failed'))
      await expect(pending).rejects.toThrow('git failed')
    }

    expect(tracker.busy).toBe(true)
    expect(tracker.selectionClears).toBe(0)
  }
)

it('clears busy for the current bulk operation', async () => {
  mocks.bulkStage.mockReset()
  mocks.bulkStage.mockResolvedValue(undefined)
  const tracker = trackedBulkOperation()
  const snapshot = taskReviewSnapshot(false, tracker.operation)

  await expect(snapshot.stageLatestIntentPaths()).resolves.toBe(true)
  expect(tracker.busy).toBe(false)
})
