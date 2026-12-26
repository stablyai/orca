import { toast } from 'sonner'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { buildRequestedReviewUsers } from '@/components/github/requested-review-users'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { appStoreActions } from '@/store/actions'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import {
  normalizeGitHubReviewerLogins,
  parseGitHubReviewerInputLogins
} from '../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { ReviewersPanelSurface } from './reviewers-panel-surface'
import {
  normalizeRemovableReviewerLogins,
  sendReviewerMutation,
  type ReviewerMutationMethod,
  withoutReviewers
} from './send-reviewer-mutation'

const MAX_REQUESTED_REVIEWERS = 15

export type ReviewerMutationContext = {
  surface: ReviewersPanelSurface
  item: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  ownerTarget: RuntimeClientTarget
  reviewRepo: GitHubRepositoryIdentity | null
  submitting: boolean
  submittingRef: { current: boolean }
  mountedRef: { current: boolean }
  localReviewRequests: GitHubAssignableUser[]
  selectedReviewerLogins: ReadonlySet<string>
  reviewerCandidates: GitHubAssignableUser[]
  reviewerInput: string
  setSubmitting: (value: boolean) => void
  setLocalReviewRequests: (value: GitHubAssignableUser[]) => void
  setReviewerInput: (value: string) => void
  setReviewerError: (message: string | null) => void
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
  onMutated: () => void
  announce: (message: string) => void
}

function isSubmitting({ surface, submitting, submittingRef }: ReviewerMutationContext): boolean {
  return surface.guardSubmitsBeforeRender ? submittingRef.current : submitting
}

/** Requests the given logins, or the ones typed in the input. */
export async function requestReviewers(
  context: ReviewerMutationContext,
  requestedLogins?: string[]
): Promise<void> {
  if (isSubmitting(context)) {
    return
  }
  const { surface, localReviewRequests, setReviewerError } = context
  const logins = normalizeGitHubReviewerLogins(
    requestedLogins ?? parseGitHubReviewerInputLogins(context.reviewerInput),
    context.selectedReviewerLogins
  )
  if (logins.length === 0) {
    setReviewerError(surface.copy(translate).enterReviewer)
    return
  }
  if (localReviewRequests.length + logins.length > MAX_REQUESTED_REVIEWERS) {
    setReviewerError(surface.copy(translate).tooManyReviewers)
    return
  }
  setReviewerError(null)
  await submitReviewerMutation(context, 'requestPRReviewers', logins)
}

export async function removeReviewers(
  context: ReviewerMutationContext,
  reviewersToRemove: string[]
): Promise<void> {
  if (isSubmitting(context)) {
    return
  }
  const logins = normalizeRemovableReviewerLogins(reviewersToRemove, context.localReviewRequests)
  if (logins.length > 0) {
    await submitReviewerMutation(context, 'removePRReviewers', logins)
  }
}

async function submitReviewerMutation(
  context: ReviewerMutationContext,
  method: ReviewerMutationMethod,
  logins: string[]
): Promise<void> {
  const { surface, item, repoPath, sourceContext, ownerTarget, mountedRef, submittingRef } = context
  const requesting = method === 'requestPRReviewers'
  const failureText = (): string => {
    const copy = surface.copy(translate)
    return requesting ? copy.requestFailed : copy.removeFailed
  }
  if (ownerTarget.kind !== 'environment' && !repoPath) {
    toast.error(surface.copy(translate).noRepoContext)
    return
  }
  submittingRef.current = true
  context.setSubmitting(true)
  try {
    const result = await sendReviewerMutation(method, {
      target: ownerTarget,
      repoPath: repoPath ?? '',
      repoId: item.repoId,
      sourceContext,
      prNumber: item.number,
      reviewers: logins,
      prRepo: context.reviewRepo
    })
    if (!mountedRef.current) {
      return
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result) ?? failureText())
      return
    }
    const nextReviewRequests = requesting
      ? buildRequestedReviewUsers(logins, context.reviewerCandidates, context.localReviewRequests)
      : withoutReviewers(context.localReviewRequests, logins)
    context.setLocalReviewRequests(nextReviewRequests)
    appStoreActions.patchWorkItem(item.id, { reviewRequests: nextReviewRequests }, item.repoId, {
      repoHostId: item.repoHostId,
      sourceContext,
      ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug ?? context.reviewRepo
    })
    context.onReviewersRequested(nextReviewRequests)
    if (ownerTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: repoPath ?? '',
          repoId: item.repoId,
          sourceContext,
          type: 'pr',
          number: item.number
        },
        { local: false }
      )
    }
    context.setReviewerInput('')
    if (surface.recordFeatureInteraction) {
      appStoreActions.recordFeatureInteraction('github-tasks')
    }
    const copy = surface.copy(translate)
    if (requesting) {
      context.announce(logins.length === 1 ? copy.reviewerRequested : copy.reviewersRequested)
    } else {
      context.announce(logins.length === 1 ? copy.reviewerRemoved : copy.reviewersRemoved)
    }
  } catch (err) {
    if (surface.logFailures) {
      console.error(`Failed to ${requesting ? 'request' : 'remove'} pull request reviewer`, err)
    }
    if (mountedRef.current) {
      toast.error(failureText())
    }
  } finally {
    submittingRef.current = false
    if (mountedRef.current) {
      context.setSubmitting(false)
    }
    // Why: a failed response doesn't prove the host kept the old reviewers; reread on every attempted write.
    context.onMutated()
  }
}
