import { expect, it, vi } from 'vitest'
import { runCreatePrIntentReviewStep } from './create-pr-intent-review-step'

type StepInput = Parameters<typeof runCreatePrIntentReviewStep>[0]

it('ends Create PR preparation quietly when Force Push is declined', async () => {
  const runRemoteAction = vi.fn(async () => ({ status: 'cancelled' as const }))
  const readEligibility = vi.fn(async () => ({ canCreate: false, blockedReason: 'needs_sync' }))
  const createReview = vi.fn(async () => {})
  const notices: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; only fields this step reads are stubbed.
  await runCreatePrIntentReviewStep({
    createHostedReviewForCreatePrIntent: createReview,
    operationTarget: { worktreeId: 'wt', worktreePath: '/repo/wt' },
    readHostedReviewCreationEligibilityForIntent: readEligibility,
    refreshBranchCompareForCreatePrIntent: vi.fn(async () => 1),
    runRemoteAction,
    setCreatePrIntentNotice: (notice: unknown) => notices.push(notice),
    snapshot: {
      abortIfStale: () => false,
      refreshIntentSnapshot: vi.fn(async () => true),
      entries: [],
      // Patch-equivalent divergence is the one case preparation picks Force Push.
      upstreamStatus: {
        hasUpstream: true,
        ahead: 1,
        behind: 1,
        behindCommitsArePatchEquivalent: true
      }
    },
    token: { branch: 'topic', baseRef: 'origin/main' }
  } as unknown as StepInput)

  expect(runRemoteAction).toHaveBeenCalledWith('force_push', expect.anything())
  expect(notices.at(-1)).toBeNull()
  expect(readEligibility).toHaveBeenCalledTimes(1)
  expect(createReview).not.toHaveBeenCalled()
})
