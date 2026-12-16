import { expect, it, vi } from 'vitest'
import { runCreatePrIntentBranchPrep } from './create-pr-intent-branch-prep'

type PrepInput = Parameters<typeof runCreatePrIntentBranchPrep>[0]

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
