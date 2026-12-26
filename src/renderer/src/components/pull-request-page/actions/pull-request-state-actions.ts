import { useGitHubOperationOwner } from '@/lib/work-items/github/useGitHubOperationScope'
import { useCallback, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { resolveGitHubPRMergeMethods } from '../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import type { GitHubPRMergeMethod } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { PullRequestPageProjectOrigin } from '../page-types'
import { changePullRequestState, mergePullRequest, setPullRequestAutoMerge } from './merge-actions'
import { markPullRequestReadyForReview } from './ready-for-review'
import { submitPullRequestReview } from './submit-review'
import type { GitHubPRReviewEvent } from '../../../../../shared/github/pull-requests/pr-review-submission'
import type { GitHubPRMergeStatePresentation } from '@/components/github/github-pr-merge-state'
import { appStoreActions } from '@/store/actions'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page/github/mutations/task-page-github-dialog-state-authority'

export type PullRequestStateActions = {
  /** Close/reopen is possible here (not merged, and a repo or project routes the write). */
  canMutateState: boolean
  /** Merge and ready-for-review need a registered repo or a runtime environment. */
  canMergeWithRepoContext: boolean
  statePending: boolean
  mergePending: boolean
  readyPending: boolean
  reviewPending: boolean
  verdictReady: boolean
  mergeMethods: ReturnType<typeof resolveGitHubPRMergeMethods>
  changeState: (nextState: 'open' | 'closed') => void
  merge: (method: GitHubPRMergeMethod, mergeDisabled: boolean) => void
  setAutoMerge: (mergePresentation: GitHubPRMergeStatePresentation) => void
  markReady: () => void
  /** Resolves true when GitHub accepted the review. */
  submitReview: (event: GitHubPRReviewEvent, body: string) => Promise<boolean>
}

/** One owner for the page's PR state writes, shared by the header menu and the status bar. */
export function usePullRequestStateActions({
  item,
  headSha,
  verdictReady,
  repoPath,
  repoId,
  sourceContext,
  projectOrigin,
  localState,
  onStateChange,
  announce,
  onMutated
}: {
  item: GitHubWorkItem
  headSha: string | undefined
  verdictReady: boolean
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: PullRequestPageProjectOrigin | undefined
  localState: GitHubWorkItem['state']
  onStateChange: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): PullRequestStateActions {
  const [statePending, setStatePending] = useState(false)
  const [mergePending, setMergePending] = useState(false)
  const [readyPending, setReadyPending] = useState(false)
  const [reviewPending, setReviewPending] = useState(false)
  const patchWorkItem = appStoreActions.patchWorkItem
  const patchProjectRowContent = appStoreActions.patchProjectRowContent
  const confirm = useConfirmationDialog()
  const mergeMethods = resolveGitHubPRMergeMethods(item.mergeMethodSettings)
  const mergeTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? repoId ?? null, sourceContext))
  )
  const { expectedGhAccount } = useGitHubOperationOwner({
    target: mergeTarget,
    repoId: repoId ?? item.repoId,
    repoPath,
    sourceContext
  })
  const prRepo = resolvePullRequestRepo(item, projectOrigin)
  const canMutateWithRepoContext =
    !!repoPath || !!projectOrigin || mergeTarget.kind === 'environment'
  const canMutateState = localState !== 'merged' && canMutateWithRepoContext
  const canMergeWithRepoContext = !!repoPath || mergeTarget.kind === 'environment'

  const applyStatePatch = useCallback(
    (state: GitHubWorkItem['state']) => {
      onStateChange(state)
      patchWorkItem(item.id, { state }, item.repoId, {
        sourceContext,
        ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
      })
      if (projectOrigin) {
        patchProjectRowContent(projectOrigin.cacheKey, projectOrigin.projectItemId, { state })
      }
    },
    [
      item.id,
      item.repoId,
      item.url,
      onStateChange,
      patchProjectRowContent,
      patchWorkItem,
      projectOrigin,
      sourceContext
    ]
  )

  const holdConfirmedProjectState = (state: GitHubWorkItem['state']): void => {
    if (!projectOrigin) {
      return
    }
    // Why: Tasks refetches on return from a Project, and its search can still list the old state.
    assertTaskPageGitHubDialogStateAuthority({
      repoId: item.repoId,
      itemId: item.id,
      state,
      sourceContext,
      ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
    })
  }

  return {
    canMutateState,
    canMergeWithRepoContext,
    statePending,
    mergePending,
    readyPending,
    reviewPending,
    verdictReady,
    mergeMethods,
    changeState: (nextState) =>
      void changePullRequestState({
        canMutateState,
        statePending,
        nextState,
        localState,
        item,
        repoPath,
        repoId,
        sourceContext,
        projectOrigin,
        prRepo,
        confirm,
        setStatePending,
        applyStatePatch,
        holdConfirmedProjectState,
        announce,
        onMutated
      }),
    merge: (method, mergeDisabled) =>
      void mergePullRequest({
        mergeDisabled,
        method,
        item,
        expectedHeadSha: headSha ?? item.headSha ?? null,
        repoPath,
        repoId,
        sourceContext,
        prRepo,
        mergeTarget,
        confirm,
        setMergePending,
        applyStatePatch,
        holdConfirmedProjectState,
        announce,
        onMutated
      }),
    setAutoMerge: (mergePresentation) =>
      void setPullRequestAutoMerge({
        canMergeWithRepoContext,
        mergePresentation,
        item,
        repoPath,
        repoId,
        sourceContext,
        prRepo,
        mergeTarget,
        mergeMethods,
        setMergePending,
        onMutated
      }),
    markReady: () => {
      if (!canMergeWithRepoContext || readyPending) {
        return
      }
      void markPullRequestReadyForReview({
        item,
        repoPath,
        repoId,
        sourceContext,
        prRepo,
        mergeTarget,
        setReadyPending,
        applyStatePatch,
        announce,
        onMutated
      })
    },
    submitReview: async (event, body) => {
      if (!canMergeWithRepoContext || reviewPending || (event !== 'COMMENT' && !verdictReady)) {
        return false
      }
      return submitPullRequestReview({
        item,
        event,
        body,
        commitId: headSha ?? null,
        repoPath,
        repoId,
        sourceContext,
        prRepo,
        reviewTarget: mergeTarget,
        expectedGhAccount,
        setReviewPending,
        onMutated
      })
    }
  }
}
