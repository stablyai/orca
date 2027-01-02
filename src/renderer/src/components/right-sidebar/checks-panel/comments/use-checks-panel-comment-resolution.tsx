import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { appStoreActions } from '@/store/actions'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { resolveChecksActionAgent } from '@/lib/source-control/ai/source-control-agent-picker'
import type { SourceControlActionId } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { useCallback, useEffect } from 'react'
import { toast } from 'sonner'
import {
  markPRCommentThreadResolved,
  restorePRCommentThreadSnapshot
} from '@/lib/source-control/review/comments/pr-comment-thread-resolution'
import { checksPanelAsyncResultKey } from '../refresh/checks-panel-async-result-key'
import {
  isGitLabDiscussionResolutionInFlight,
  resolveGitLabMRDiscussionForChecks
} from '../review-data/gitlab-review-client'
import { checksPanelReviewStableKey, clearPendingPRCommentAiAck } from './pr-comments-ai-launch-ack'
import type { PRComment } from '#shared/github/comments/comment-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { isReviewThreadResolutionInFlight } from '@/store/github/review-threads/review-thread-resolution-in-flight'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { errorMessage } from '#shared/errors/error-message'
import type { GitLabDiscussionResolveResult } from '#shared/gitlab/gitlab-types'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export function useChecksPanelCommentResolution({
  workspace,
  commentsRead,
  readTracking,
  agentLaunch,
  review,
  eligibility
}: Pick<
  ChecksPanelGroups,
  'workspace' | 'commentsRead' | 'readTracking' | 'agentLaunch' | 'review' | 'eligibility'
>) {
  const t = useTranslate()
  const { activeWorktree, activeWorktreeId, branch, detectedAgentIds, repo } = workspace
  const { commentsLoading, setComments } = commentsRead
  const { asyncResultKeyRef } = readTracking
  const {
    claimedCommentResolutionRef,
    commentResolutionAckBusy,
    pendingCommentResolutionRef,
    setAgentComposerState,
    commentResolutionLaunchAcceptedRef
  } = agentLaunch
  const { resolveReviewThread } = appStoreActions
  const { activeGitLabReview, activeReview, pr, prCacheKey, prNumber } = review
  const { commentsCacheKey, sourceControlAiActionsVisible } = eligibility
  const handleResolve = useCallback(
    async (
      threadId: string,
      resolve: boolean,
      options: { notifyOnFailure?: boolean } = {}
    ): Promise<boolean> => {
      const notifyOnFailure = options.notifyOnFailure !== false
      const rollbackThread = (previousThreadComments: PRComment[]): void => {
        setComments((prev) => restorePRCommentThreadSnapshot(prev, previousThreadComments))
      }
      if (repo && activeGitLabReview) {
        if (isGitLabDiscussionResolutionInFlight(threadId)) {
          return true
        }
        const requestKey = asyncResultKeyRef.current
        let previousThreadComments: PRComment[] = []
        let result: GitLabDiscussionResolveResult
        try {
          const repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, activeWorktree)
          setComments((prev) => {
            previousThreadComments = prev.filter((comment) => comment.threadId === threadId)
            return markPRCommentThreadResolved(prev, threadId, resolve)
          })
          result = await resolveGitLabMRDiscussionForChecks({
            repoPath: repo.path,
            repoId: repo.id,
            iid: activeGitLabReview.number,
            discussionId: threadId,
            resolved: resolve,
            repoOwnerExecutionHostId,
            projectRef: activeGitLabReview.gitlabProject
          })
        } catch (error) {
          result = { ok: false, error: errorMessage(error) }
        }
        if (!result.ok) {
          if (
            previousThreadComments.length > 0 &&
            checksPanelReviewStableKey(asyncResultKeyRef.current) ===
              checksPanelReviewStableKey(requestKey)
          ) {
            rollbackThread(previousThreadComments)
          }
          if (notifyOnFailure) {
            toast.error(codeHostErrorText(result))
          }
          return false
        }
        return true
      }
      if (!repo || !prNumber) {
        return false
      }
      // Why: skip the local optimistic flip too; the store no-ops overlapping requests.
      if (isReviewThreadResolutionInFlight(useAppStore.getState(), threadId)) {
        return true
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr?.prRepo,
        pr?.headSha
      )
      let previousThreadComments: PRComment[] = []
      let ok: boolean
      try {
        const repoOwnerExecutionHostId = forgeOwnerHostIdForWorkspace(repo, activeWorktree)
        setComments((prev) => {
          previousThreadComments = prev.filter((comment) => comment.threadId === threadId)
          return markPRCommentThreadResolved(prev, threadId, resolve)
        })
        ok = await resolveReviewThread(repo.path, prNumber, threadId, resolve, {
          repoId: repo.id,
          repoOwnerExecutionHostId,
          prRepo: pr?.prRepo
        })
      } catch {
        ok = false
      }
      if (!ok) {
        // Why: a head push mid-request must not strand the optimistic state the cache re-read copied in.
        if (
          previousThreadComments.length > 0 &&
          checksPanelReviewStableKey(asyncResultKeyRef.current) ===
            checksPanelReviewStableKey(requestKey)
        ) {
          const stored = useAppStore.getState().commentsCache[commentsCacheKey]?.data
          if (stored) {
            setComments(stored)
          } else {
            rollbackThread(previousThreadComments)
          }
        }
        if (notifyOnFailure) {
          toast.error(
            translate(
              'auto.components.right.sidebar.ChecksPanel.5788d1059d',
              'Could not update review thread. Check the GitHub API budget.'
            )
          )
        }
      }
      return ok
    },
    [
      activeGitLabReview,
      asyncResultKeyRef,
      branch,
      commentsCacheKey,
      pr?.headSha,
      pr?.prRepo,
      prCacheKey,
      prNumber,
      repo,
      resolveReviewThread,
      activeWorktree,
      setComments
    ]
  )

  const canTargetPRComments = Boolean(repo && prNumber && pr?.prRepo)
  const commentsDisabledReason = canTargetPRComments
    ? undefined
    : t(
        'auto.components.right.sidebar.checks.panel.content.commentingRequiresGitHubPrTarget',
        'Commenting requires a GitHub PR repository target.'
      )
  const launchWorkspace = worktreeLaunchWorkspace(activeWorktreeId ?? '')
  const observation = useAgentMenuObservation(
    activeWorktreeId,
    sourceControlAiActionsVisible,
    useAgentDetectionTargetForWorktree(activeWorktreeId),
    { revalidateStaleInventory: false }
  )
  const launchState = useAppStore.getState()
  const noAgentFor = (actionId: SourceControlActionId): boolean =>
    !observation.preferencesPending &&
    detectedAgentIds != null &&
    resolveChecksActionAgent(
      launchState,
      actionId,
      repo?.id,
      launchWorkspace,
      detectedAgentIds,
      observation.preferences
    ) == null
  const actionDisabledReason = (actionId: SourceControlActionId): string | undefined =>
    !activeWorktreeId
      ? t(
          'auto.components.right.sidebar.checks.panel.content.selectWorkspaceBeforeAiAction',
          'Select a workspace before launching an AI action.'
        )
      : noAgentFor(actionId)
        ? t(
            'auto.components.right.sidebar.source.control.ai.recovery.launch.9bbd9077a2',
            'No enabled AI agents. Configure agents in Settings.'
          )
        : undefined
  const aiActionDisabledReason = actionDisabledReason('resolveConflicts')
  const fixChecksDisabledReason = actionDisabledReason('fixChecks')
  useEffect(() => {
    if (!sourceControlAiActionsVisible) {
      setAgentComposerState(null)
      pendingCommentResolutionRef.current = null
      claimedCommentResolutionRef.current = null
      commentResolutionLaunchAcceptedRef.current = false
      clearPendingPRCommentAiAck()
    }
  }, [
    sourceControlAiActionsVisible,
    claimedCommentResolutionRef,
    pendingCommentResolutionRef,
    commentResolutionLaunchAcceptedRef,
    setAgentComposerState
  ])
  const commentResolutionBlockedReason = commentResolutionAckBusy
    ? t(
        'auto.components.right.sidebar.checks.panel.content.commentLaunchStillFinishing',
        'Still finishing the previous comment launch.'
      )
    : commentsLoading
      ? t(
          'auto.components.right.sidebar.checks.panel.content.commentsStillLoading',
          'Comments are still loading.'
        )
      : actionDisabledReason('resolveComments')
        ? actionDisabledReason('resolveComments')
        : !activeReview
          ? t(
              'auto.components.right.sidebar.checks.panel.content.openReviewBeforeAiAction',
              'Open a PR or MR before launching an AI action.'
            )
          : !repo
            ? t(
                'auto.components.editor.check.run.details.fix.with.ai.4f2d9a8c17',
                'Select a repository before launching an AI action.'
              )
            : activeReview.provider === 'github' && !prNumber
              ? t(
                  'auto.components.right.sidebar.checks.panel.content.openGitHubPrBeforeResolvingComments',
                  'Open a GitHub PR before resolving comments.'
                )
              : activeReview.provider === 'gitlab' && !activeGitLabReview
                ? t(
                    'auto.components.right.sidebar.checks.panel.content.openGitLabMrBeforeResolvingComments',
                    'Open a GitLab MR before resolving comments.'
                  )
                : undefined
  return {
    handleResolve,
    canTargetPRComments,
    commentsDisabledReason,
    aiActionDisabledReason,
    fixChecksDisabledReason,
    commentResolutionBlockedReason
  }
}

export type ChecksPanelCommentResolutionState = ReturnType<typeof useChecksPanelCommentResolution>
