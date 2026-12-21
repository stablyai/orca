import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import {
  normalizeGitHubReviewerLogins,
  parseGitHubReviewerInputLogins
} from '../../../../../shared/github/pull-requests/pr-reviewer-display'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { buildRequestedReviewUsers } from '@/components/github/work-item-state-presentation'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

type ReviewerRequestArgs = {
  submitting: boolean
  selectedReviewerLogins: Set<string>
  localReviewRequests: GitHubAssignableUser[]
  ownerTarget: RuntimeClientTarget
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  item: GitHubWorkItem
  reviewRepo: GitHubOwnerRepo | null
  reviewerPanelMountedRef: { current: boolean }
  reviewerCandidates: GitHubAssignableUser[]
  setSubmitting: (value: boolean) => void
  setLocalReviewRequests: (value: GitHubAssignableUser[]) => void
  setReviewerInput: (value: string) => void
  patchWorkItem: (
    id: string,
    patch: { reviewRequests: GitHubAssignableUser[] },
    repoId: string | undefined,
    options: { sourceContext?: TaskSourceContext | null }
  ) => void
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
  onMutated: () => void
}

export async function requestPRReviewers({
  submitting,
  requestedLogins,
  setReviewerError,
  reviewerInput,
  selectedReviewerLogins,
  localReviewRequests,
  ownerTarget,
  repoPath,
  sourceContext,
  item,
  reviewRepo,
  reviewerPanelMountedRef,
  reviewerCandidates,
  setSubmitting,
  setLocalReviewRequests,
  setReviewerInput,
  patchWorkItem,
  onReviewersRequested,
  onMutated
}: ReviewerRequestArgs & {
  requestedLogins?: string[]
  setReviewerError: (message: string | null) => void
  reviewerInput: string
}): Promise<void> {
  if (submitting) {
    return
  }
  const logins = normalizeGitHubReviewerLogins(
    requestedLogins ?? parseGitHubReviewerInputLogins(reviewerInput),
    selectedReviewerLogins
  )
  if (logins.length === 0) {
    setReviewerError(translate('auto.components.GitHubItemDialog.94ab23a9f9', 'Enter a reviewer'))
    return
  }
  if (localReviewRequests.length + logins.length > 15) {
    setReviewerError(
      translate('auto.components.GitHubItemDialog.12e761610e', 'You can request up to 15 reviewers')
    )
    return
  }
  setReviewerError(null)
  const target = ownerTarget
  if (target.kind !== 'environment' && !repoPath) {
    toast.error(
      translate(
        'auto.components.GitHubItemDialog.b4af16bf43',
        'No repo context available for this pull request.'
      )
    )
    return
  }
  setSubmitting(true)
  try {
    const runtimeRepo = getGitHubRuntimeRepoId(sourceContext, item.repoId)
    const result =
      target.kind === 'environment'
        ? await callRuntimeRpc<{ ok: boolean; error?: string }>(
            target,
            'github.requestPRReviewers',
            {
              repo: runtimeRepo,
              prNumber: item.number,
              reviewers: logins,
              prRepo: reviewRepo
            },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.requestPRReviewers({
            repoPath: repoPath ?? '',
            repoId: item.repoId,
            sourceContext,
            prNumber: item.number,
            reviewers: logins,
            prRepo: reviewRepo
          })
    if (!reviewerPanelMountedRef.current) {
      return
    }
    if (!result.ok) {
      toast.error(
        codeHostErrorText(result) ??
          translate('auto.components.GitHubItemDialog.c42d942b75', 'Failed to request reviewer')
      )
      return
    }
    const nextReviewRequests = buildRequestedReviewUsers(
      logins,
      reviewerCandidates,
      localReviewRequests
    )
    setLocalReviewRequests(nextReviewRequests)
    patchWorkItem(item.id, { reviewRequests: nextReviewRequests }, item.repoId, {
      sourceContext
    })
    onReviewersRequested(nextReviewRequests)
    if (target.kind === 'environment') {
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
    setReviewerInput('')
    useAppStore.getState().recordFeatureInteraction('github-tasks')
    toast.success(
      logins.length === 1
        ? translate('auto.components.GitHubItemDialog.ea985e657f', 'Reviewer requested')
        : translate('auto.components.GitHubItemDialog.c016e4bac3', 'Reviewers requested')
    )
  } catch {
    if (reviewerPanelMountedRef.current) {
      toast.error(
        translate('auto.components.GitHubItemDialog.c42d942b75', 'Failed to request reviewer')
      )
    }
  } finally {
    if (reviewerPanelMountedRef.current) {
      setSubmitting(false)
    }
    // Why: a failed response doesn't prove the host kept the old reviewers; reread on every attempted write.
    onMutated()
  }
}

export async function removePRReviewers({
  submitting,
  reviewersToRemove,
  localReviewRequests,
  ownerTarget,
  repoPath,
  sourceContext,
  item,
  reviewRepo,
  reviewerPanelMountedRef,
  setSubmitting,
  setLocalReviewRequests,
  setReviewerInput,
  patchWorkItem,
  onReviewersRequested,
  onMutated
}: ReviewerRequestArgs & {
  reviewersToRemove: string[]
}): Promise<void> {
  if (submitting) {
    return
  }
  const selected = new Set(localReviewRequests.map((reviewer) => reviewer.login.toLowerCase()))
  const logins = reviewersToRemove
    .map((reviewer) => reviewer.trim().replace(/^@/, ''))
    .filter((reviewer) => reviewer.length > 0 && selected.has(reviewer.toLowerCase()))
  if (logins.length === 0) {
    return
  }
  const target = ownerTarget
  if (target.kind !== 'environment' && !repoPath) {
    toast.error(
      translate(
        'auto.components.GitHubItemDialog.b4af16bf43',
        'No repo context available for this pull request.'
      )
    )
    return
  }
  setSubmitting(true)
  try {
    const runtimeRepo = getGitHubRuntimeRepoId(sourceContext, item.repoId)
    const result =
      target.kind === 'environment'
        ? await callRuntimeRpc<{ ok: boolean; error?: string }>(
            target,
            'github.removePRReviewers',
            {
              repo: runtimeRepo,
              prNumber: item.number,
              reviewers: logins,
              prRepo: reviewRepo
            },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.removePRReviewers({
            repoPath: repoPath ?? '',
            repoId: item.repoId,
            sourceContext,
            prNumber: item.number,
            reviewers: logins,
            prRepo: reviewRepo
          })
    if (!reviewerPanelMountedRef.current) {
      return
    }
    if (!result.ok) {
      toast.error(
        codeHostErrorText(result) ??
          translate('auto.components.GitHubItemDialog.73487fb975', 'Failed to remove reviewer')
      )
      return
    }
    const removed = new Set(logins.map((login) => login.toLowerCase()))
    const nextReviewRequests = localReviewRequests.filter(
      (reviewer) => !removed.has(reviewer.login.toLowerCase())
    )
    setLocalReviewRequests(nextReviewRequests)
    patchWorkItem(item.id, { reviewRequests: nextReviewRequests }, item.repoId, {
      sourceContext
    })
    onReviewersRequested(nextReviewRequests)
    if (target.kind === 'environment') {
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
    setReviewerInput('')
    useAppStore.getState().recordFeatureInteraction('github-tasks')
    toast.success(
      logins.length === 1
        ? translate('auto.components.GitHubItemDialog.69515bff81', 'Reviewer removed')
        : translate('auto.components.GitHubItemDialog.2e69540652', 'Reviewers removed')
    )
  } catch {
    if (reviewerPanelMountedRef.current) {
      toast.error(
        translate('auto.components.GitHubItemDialog.73487fb975', 'Failed to remove reviewer')
      )
    }
  } finally {
    if (reviewerPanelMountedRef.current) {
      setSubmitting(false)
    }
    // Why: a failed response doesn't prove the host kept the old reviewers; reread on every attempted write.
    onMutated()
  }
}
