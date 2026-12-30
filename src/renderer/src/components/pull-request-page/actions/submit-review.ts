import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
  GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { GitHubPRReviewEvent } from '../../../../../shared/github/pull-requests/pr-review-submission'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

function submittedMessage(event: GitHubPRReviewEvent): string {
  if (event === 'APPROVE') {
    return translate('auto.components.PullRequestPage.reviewApproved', 'Pull request approved')
  }
  if (event === 'REQUEST_CHANGES') {
    return translate('auto.components.PullRequestPage.reviewChangesRequested', 'Changes requested')
  }
  return translate('auto.components.PullRequestPage.reviewCommented', 'Review submitted')
}

/** Resolves true once GitHub accepted the review, so the composer can clear its draft. */
export async function submitPullRequestReview(args: {
  item: GitHubWorkItem
  event: GitHubPRReviewEvent
  body: string
  commitId: string | null
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  expectedGhAccount?: GhAccountBinding | null
  reviewTarget: RuntimeClientTarget
  setReviewPending: (value: boolean) => void
  onMutated: () => void
}): Promise<boolean> {
  args.setReviewPending(true)
  try {
    let result: Awaited<ReturnType<typeof window.api.gh.submitPRReview>>
    if (args.reviewTarget.kind === 'environment') {
      await assertRuntimeEnvironmentCapability(
        args.reviewTarget.environmentId,
        GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
        GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE
      )
      result = await callRememberedRuntimeWrite(
        args.reviewTarget,
        'github.submitPRReview',
        {
          repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
          prNumber: args.item.number,
          prRepo: args.prRepo,
          reviewEvent: args.event,
          body: args.body,
          commitId: args.commitId,
          expectedGhAccount: args.expectedGhAccount
        },
        { timeoutMs: 30_000 }
      )
    } else {
      result = await window.api.gh.submitPRReview({
        repoPath: args.repoPath ?? '',
        repoId: args.repoId ?? undefined,
        sourceContext: args.sourceContext,
        prNumber: args.item.number,
        prRepo: args.prRepo,
        reviewEvent: args.event,
        body: args.body,
        commitId: args.commitId,
        expectedGhAccount: args.expectedGhAccount
      })
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return false
    }
    if (args.reviewTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    toast.success(submittedMessage(args.event))
    return true
  } catch (err) {
    toast.error(
      readIpcErrorDetail(err) ??
        translate('auto.components.PullRequestPage.reviewFailed', 'Failed to submit review')
    )
    return false
  } finally {
    args.setReviewPending(false)
    // Why: a timeout doesn't prove GitHub rejected the review; reread so the page shows what landed.
    args.onMutated()
  }
}
