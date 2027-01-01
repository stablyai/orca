import { useEffect, useRef } from 'react'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { useTranslate } from '@/i18n/use-translate'
import type { HostedReviewActionModel } from './HostedReviewActions'
import {
  resolvePullRequestPrimary,
  type PullRequestAction,
  type PullRequestBlockers,
  type PullRequestPrimary
} from './pull-request-primary'
import {
  pullRequestStatusMenuItems,
  pullRequestStatusMenuTarget,
  type PullRequestStatusAccess,
  type PullRequestStatusMenuItem
} from './pull-request-status-change'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'

export type PullRequestHeaderActions = {
  primary: PullRequestPrimary | null
  /** `primary` and `menu` say which half shows the spinner. */
  busy: 'primary' | 'menu' | null
  writing: boolean
  actionError: string | null
  run: (action: PullRequestAction) => void
}

/** Binds the review's main button and its menu to the panel's one set of review writes. */
export function usePullRequestHeaderActions({
  review,
  githubPR,
  actions,
  access,
  blockers
}: {
  review: HostedReviewActionInfo
  githubPR?: PRInfo | null
  actions: HostedReviewActionModel
  /** Null until read. Pass 'legacy' when the read failed, so main's own actions stay reachable. */
  access: PullRequestStatusAccess | null
  blockers: Omit<PullRequestBlockers, 'merge' | 'canDeleteWorkspace' | 'conflictSummary'>
}): PullRequestHeaderActions {
  const t = useTranslate()
  const primary = resolvePullRequestPrimary(
    review,
    access,
    {
      ...blockers,
      conflictSummary: githubPR?.conflictSummary,
      canDeleteWorkspace: actions.canDeleteWorkspace,
      merge: {
        mergePresentation: actions.mergePresentation,
        mergeMethods: actions.mergeMethods,
        stackUsesMergeQueue: actions.stackUsesMergeQueue,
        isStack: actions.stackMergeLabel !== undefined,
        viewerDenied: !actions.isGitLab && githubPR?.viewerCanMerge === false
      }
    },
    t
  )
  // A toast's Retry runs after later renders, so it checks the live review, not this render's.
  const live = useRef({ state: review.state, access })
  useEffect(() => {
    live.current = { state: review.state, access }
  })

  const setStatus = (item: PullRequestStatusMenuItem): void => {
    const target = pullRequestStatusMenuTarget(item)
    const stillAllowed = (): boolean =>
      live.current.state !== target &&
      (live.current.access === null ||
        pullRequestStatusMenuItems(live.current.state, live.current.access).includes(item))
    void actions.handleSetStatus(target, stillAllowed)
  }
  const run = (action: PullRequestAction): void => {
    switch (action.kind) {
      case 'merge':
        return void actions.handleMerge(action.method)
      case 'auto-merge':
        return void actions.handleAutoMerge()
      case 'status':
        return setStatus(action.item)
      case 'delete-workspace':
        return actions.handleDeleteWorktree()
      case 'resolve-conflicts':
        return blockers.conflicts?.run()
      case 'fix-checks':
        return blockers.failingChecks?.run()
      case 'resolve-comments':
        return blockers.openThreads?.run()
      case 'queued':
    }
  }

  const writing = actions.writing || actions.isDeletingWorktree
  const isPrimaryBusy = (action: PullRequestAction): boolean => {
    switch (action.kind) {
      case 'merge':
      case 'auto-merge':
        return actions.merging
      case 'status':
        return (
          actions.statusPending !== null &&
          actions.statusPending === pullRequestStatusMenuTarget(action.item)
        )
      case 'delete-workspace':
        return actions.isDeletingWorktree
      case 'resolve-conflicts':
        return blockers.conflicts?.busy ?? false
      case 'fix-checks':
        return blockers.failingChecks?.busy ?? false
      case 'resolve-comments':
        return blockers.openThreads?.busy ?? false
      case 'queued':
        return false
    }
  }
  const primaryBusy = primary !== null && isPrimaryBusy(primary.action)
  return {
    primary,
    busy: primaryBusy ? 'primary' : writing ? 'menu' : null,
    writing,
    actionError: actions.actionError,
    run
  }
}
