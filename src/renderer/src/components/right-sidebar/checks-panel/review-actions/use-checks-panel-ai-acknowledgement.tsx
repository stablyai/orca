import { useCallback, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import {
  acknowledgePRCommentsAfterAiLaunch,
  checksPanelReviewStableKey,
  setPendingPRCommentAiAck,
  takePendingPRCommentAiAck
} from '../comments/pr-comments-ai-launch-ack'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelReviewDataState } from '../review-data/use-checks-panel-review-data'
import type { ChecksPanelPollingState } from '../refresh/use-checks-panel-polling'
import { buildSnapshottedThreadResolver } from '../comments/pr-comment-snapshotted-thread-resolver'
import { markPRCommentThreadResolved } from '@/lib/source-control/review/comments/pr-comment-thread-resolution'
import { resolveGitLabMRDiscussionForChecks } from '../review-data/gitlab-review-client'
import { clearPRCommentsListSelection } from '../comments/pr-comments-list-selection'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { shouldResolveReviewThreadsOnAiSend } from '../../../../../../shared/source-control/hosted-review/review-thread-ai-send-settings'
import type { ChecksAgentComposerState } from '../panel/panel-state-types'
import type { HostedReviewInfo as ChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

type ChecksPanelAiAcknowledgementInput = Pick<
  ChecksPanelControllerState,
  | 'asyncResultKeyRef'
  | 'claimedCommentResolutionRef'
  | 'commentsSelectionClearTokenRef'
  | 'pendingCommentResolutionRef'
  | 'resolveReviewThread'
  | 'setCommentResolutionAckBusyNow'
  | 'setComments'
  | 'setCommentsSelectionClearRequest'
  | 'commentResolutionLaunchAcceptedRef'
> &
  Pick<ChecksPanelReviewDataState, 'fetchComments'> &
  Pick<ChecksPanelPollingState, 'fetchGitLabDetails'>

export function useChecksPanelAiAcknowledgement(model: ChecksPanelAiAcknowledgementInput) {
  const t = useTranslate()
  const {
    asyncResultKeyRef,
    claimedCommentResolutionRef,
    commentsSelectionClearTokenRef,
    fetchComments,
    fetchGitLabDetails,
    pendingCommentResolutionRef,
    resolveReviewThread,
    setCommentResolutionAckBusyNow,
    setComments,
    setCommentsSelectionClearRequest,
    commentResolutionLaunchAcceptedRef
  } = model
  const clearSentCommentSelection = useCallback(
    (reviewContextKey: string): void => {
      clearPRCommentsListSelection(reviewContextKey)
      commentsSelectionClearTokenRef.current += 1
      setCommentsSelectionClearRequest({
        contextKey: reviewContextKey,
        token: commentsSelectionClearTokenRef.current
      })
    },
    [commentsSelectionClearTokenRef, setCommentsSelectionClearRequest]
  )

  const refreshCommentsAfterBulkResolve = useCallback(
    async (provider: ChecksPanelReview['provider']): Promise<void> => {
      if (provider === 'gitlab') {
        await fetchGitLabDetails({ commitAsCurrent: true })
        return
      }
      await fetchComments({ force: true, userRefresh: true })
    },
    [fetchComments, fetchGitLabDetails]
  )

  const refreshCommentsRef = useRef(refreshCommentsAfterBulkResolve)
  useLayoutEffect(() => {
    refreshCommentsRef.current = refreshCommentsAfterBulkResolve
  }, [refreshCommentsAfterBulkResolve])

  const resolveSelectedThreadsAfterLaunch = useCallback(
    async (resolution: NonNullable<ChecksAgentComposerState['commentResolution']>) => {
      clearSentCommentSelection(resolution.reviewContextKey)
      // Why: some teams resolve a thread only once its fix is pushed (#22339).
      if (!shouldResolveReviewThreadsOnAiSend(useAppStore.getState().settings)) {
        toast.success(
          translate('auto.components.right.sidebar.ChecksPanel.6f2a8d13b4', 'Started the agent.')
        )
        return
      }
      // Ignore headSha churn; abort only when the user leaves this review/panel.
      const launchStableKey = checksPanelReviewStableKey(resolution.reviewContextKey)
      // Host calls keep the snapshotted target; gate UI writes so resolves cannot appear in another review.
      const isPanelStillOnLaunchReview = (): boolean =>
        checksPanelReviewStableKey(asyncResultKeyRef.current) === launchStableKey
      let lastHostError: string | undefined
      const resolveSnapshottedThread = buildSnapshottedThreadResolver({
        provider: resolution.provider,
        githubResolveTarget: resolution.githubResolveTarget,
        gitlabTarget: resolution.gitlabTarget,
        resolveReviewThread,
        resolveGitLabDiscussion: resolveGitLabMRDiscussionForChecks,
        isPanelStillOnLaunchReview,
        onResolvedOptimistically: (threadId) => {
          setComments((prev) => markPRCommentThreadResolved(prev, threadId, true))
        },
        onResolveFailed: ({ threadId, error }) => {
          lastHostError =
            error ||
            translate(
              'auto.components.right.sidebar.ChecksPanel.430f1a62d4',
              'Could not resolve the selected thread on the host.'
            )
          console.warn('Post-launch thread resolve failed:', threadId, error)
        }
      })
      const counts = await acknowledgePRCommentsAfterAiLaunch({
        groups: resolution.selectedGroups,
        resolveThread: resolveSnapshottedThread
      })

      if (isPanelStillOnLaunchReview()) {
        await refreshCommentsRef.current(resolution.provider)
      }

      if (counts.failed > 0) {
        toast.error(
          translate(
            'auto.components.right.sidebar.ChecksPanel.3b7d0e95c2',
            'Started the agent. Threads resolved: {{value0}}, failed: {{value1}}.{{value2}}',
            {
              value0: counts.resolved,
              value1: counts.failed,
              value2: lastHostError ? ` ${lastHostError}` : ''
            }
          )
        )
        return
      }
      toast.success(
        counts.resolved > 0
          ? translate(
              'auto.components.right.sidebar.ChecksPanel.9e41c7a6d8',
              'Started the agent. Threads resolved: {{value0}}.',
              { value0: counts.resolved }
            )
          : translate('auto.components.right.sidebar.ChecksPanel.6f2a8d13b4', 'Started the agent.')
      )
    },
    [clearSentCommentSelection, resolveReviewThread, setComments, asyncResultKeyRef]
  )

  const commentLaunchCallbacks = (
    resolution: NonNullable<ChecksAgentComposerState['commentResolution']>
  ) => {
    let delivered = false
    return {
      onLaunchAccepted: () => {
        takePendingPRCommentAiAck(resolution)
        if (pendingCommentResolutionRef.current === resolution) {
          pendingCommentResolutionRef.current = null
        }
        claimedCommentResolutionRef.current = resolution
        commentResolutionLaunchAcceptedRef.current = true
        setCommentResolutionAckBusyNow(true)
      },
      onLaunchAborted: () => {
        if (claimedCommentResolutionRef.current === resolution) {
          claimedCommentResolutionRef.current = null
        }
        commentResolutionLaunchAcceptedRef.current = false
        pendingCommentResolutionRef.current = resolution
        setPendingPRCommentAiAck(resolution)
        setCommentResolutionAckBusyNow(false)
      },
      onLaunched: () => {
        if (delivered) {
          return
        }
        delivered = true
        takePendingPRCommentAiAck(resolution)
        if (pendingCommentResolutionRef.current === resolution) {
          pendingCommentResolutionRef.current = null
        }
        if (claimedCommentResolutionRef.current === resolution) {
          claimedCommentResolutionRef.current = null
        }
        commentResolutionLaunchAcceptedRef.current = false
        setCommentResolutionAckBusyNow(true)
        void resolveSelectedThreadsAfterLaunch(resolution)
          .catch((err) => {
            console.warn('Failed to resolve selected review threads after AI launch:', err)
            toast.error(
              t(
                'auto.components.right.sidebar.ChecksPanel.d84c2f0e61',
                'Started the agent, but could not resolve the selected threads.'
              )
            )
          })
          .finally(() => setCommentResolutionAckBusyNow(false))
      }
    }
  }
  return {
    clearSentCommentSelection,
    refreshCommentsAfterBulkResolve,
    resolveSelectedThreadsAfterLaunch,
    commentLaunchCallbacks
  }
}

export type ChecksPanelAiAcknowledgementState = ReturnType<typeof useChecksPanelAiAcknowledgement>
