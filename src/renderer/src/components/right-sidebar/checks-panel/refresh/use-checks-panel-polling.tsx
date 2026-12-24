import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useChecksDetailTimer } from './use-checks-detail-timer'
import {
  ChecksDetailPollingPolicy,
  nextChecksPollBackoffMs
} from '../../../../../../shared/github/checks/checks-detail-polling-policy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  gitLabPipelineJobsToPRChecks,
  gitLabPipelineToPRCheck
} from '../../../../../../shared/source-control/checks/gitlab/gitlab-pipeline-checks'
import {
  checksPanelAsyncResultKey,
  checksPanelHostedReviewAsyncResultKey
} from './checks-panel-async-result-key'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelComposerState } from '../review-actions/use-checks-panel-composer-state'
import {
  fetchGitLabMRDetailsForChecks,
  gitLabMRCommentsToPRComments
} from '../review-data/gitlab-review-client'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { isWslDistroNotRunningRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import {
  admitGitLabDetailRead,
  commitGitLabDetailReadOwner,
  isLatestGitLabDetailRead,
  releaseGitLabDetailReadLoading,
  retireGitLabDetailReadOwner
} from './gitlab-detail-read-owner'

export type ChecksPanelPollingInput = Pick<
  ChecksPanelContextState,
  | 'activeGitLabReview'
  | 'gitLabDetailReadOwnerKey'
  | 'gitLabDetailReadOwnerRef'
  | 'hostedReviewCacheKey'
  | 'pr'
  | 'prCacheKey'
  | 'prNumber'
  | 'setGitLabDetailLoadingOwnerKey'
> &
  Pick<
    ChecksPanelControllerState,
    | 'asyncResultKeyRef'
    | 'activeWorktree'
    | 'branch'
    | 'fetchPRChecks'
    | 'isPanelVisible'
    | 'pollIntervalRef'
    | 'prevChecksRef'
    | 'repo'
    | 'setChecks'
    | 'setChecksError'
    | 'setChecksLoading'
    | 'setComments'
    | 'setCommentsError'
    | 'setCommentsLoading'
    | 'gitLabProjectRefRef'
  > &
  Pick<ChecksPanelComposerState, 'isCurrentAsyncResult'>

export function useChecksPanelPolling(model: ChecksPanelPollingInput) {
  const modelRef = useRef(model)
  const [policy] = useState(() => new ChecksDetailPollingPolicy())
  const policyRef = useRef(policy)
  useEffect(() => {
    modelRef.current = model
  })
  const { activeGitLabReview, pr, prNumber, prCacheKey, branch, repo, hostedReviewCacheKey } = model
  const requestIdentity = JSON.stringify([
    repo?.id,
    repo?.path,
    repo?.executionHostId,
    repo?.connectionId,
    model.activeWorktree?.hostId,
    branch,
    activeGitLabReview ? 'gitlab' : 'github',
    activeGitLabReview?.number ?? prNumber,
    activeGitLabReview?.headSha ?? pr?.headSha,
    activeGitLabReview?.gitlabProject?.host,
    activeGitLabReview?.gitlabProject?.path,
    pr?.prRepo?.owner,
    pr?.prRepo?.repo,
    pr?.prRepo?.host,
    activeGitLabReview ? hostedReviewCacheKey : prCacheKey
  ])
  const {
    gitLabDetailReadOwnerKey,
    gitLabDetailReadOwnerRef,
    gitLabProjectRefRef,
    setChecksLoading,
    setCommentsLoading,
    setGitLabDetailLoadingOwnerKey
  } = model
  // Commit-time GitLab read owner: a discarded render can't open an epoch, and cleanup (owner change,
  // unmount, Strict Mode replay) retires it with no state writes after disposal.
  useLayoutEffect(() => {
    const owner = gitLabDetailReadOwnerRef.current
    const { ownerChanged, clearLoading } = commitGitLabDetailReadOwner(
      owner,
      gitLabDetailReadOwnerKey
    )
    if (ownerChanged) {
      // Job traces must not resolve against the previous owner's (possibly fork) project.
      gitLabProjectRefRef.current = null
    }
    if (clearLoading) {
      setChecksLoading(false)
      setCommentsLoading(false)
      setGitLabDetailLoadingOwnerKey(null)
    }
    return () => retireGitLabDetailReadOwner(owner)
  }, [
    gitLabDetailReadOwnerKey,
    gitLabDetailReadOwnerRef,
    gitLabProjectRefRef,
    setChecksLoading,
    setCommentsLoading,
    setGitLabDetailLoadingOwnerKey
  ])
  const fetchChecks = useCallback(
    async ({
      force = false,
      prNumberOverride,
      wakeWslDistro = false,
      background = false
    }: {
      force?: boolean
      prNumberOverride?: number | null
      /** Refresh or a check action: a user act that may start a stopped WSL distro. */
      wakeWslDistro?: boolean
      /** The panel's own timer: a paired host may answer from its last read at its cadence. */
      background?: boolean
    } = {}) => {
      const {
        repo,
        prNumber,
        branch,
        pr,
        prCacheKey,
        fetchPRChecks,
        isCurrentAsyncResult,
        setChecksLoading,
        setChecks,
        setChecksError,
        pollIntervalRef,
        prevChecksRef
      } = modelRef.current
      const targetPRNumber = prNumberOverride ?? prNumber
      if (!repo || !targetPRNumber) {
        return
      }
      setChecksLoading(true)
      await runWithFinally(
        async () => {
          try {
            const requestKey = checksPanelAsyncResultKey(
              prCacheKey,
              branch,
              targetPRNumber,
              pr?.prRepo,
              pr?.headSha
            )
            const result = await fetchPRChecks(
              repo.path,
              targetPRNumber,
              branch,
              pr?.headSha,
              pr?.prRepo,
              {
                force,
                throwOnError: true,
                repoId: repo.id,
                repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
                ...(wakeWslDistro ? { wakeWslDistro: true } : {}),
                ...(background ? { background: true } : {})
              }
            )
            if (!isCurrentAsyncResult(requestKey)) {
              return
            }
            setChecks(result)

            // Unchanged details back off; a changed result restores the selected cadence.
            const signature = policyRef.current.accept(result)
            pollIntervalRef.current = nextChecksPollBackoffMs(
              pollIntervalRef.current,
              signature === prevChecksRef.current ? 'unchanged' : 'changed'
            )
            prevChecksRef.current = signature
          } catch (err) {
            if (
              !isCurrentAsyncResult(
                checksPanelAsyncResultKey(
                  prCacheKey,
                  branch,
                  targetPRNumber,
                  pr?.prRepo,
                  pr?.headSha
                )
              )
            ) {
              return
            }
            // A stopped WSL distro is refused, not failed: the shown checks stay, Refresh starts it.
            if (!isWslDistroNotRunningRefusal(err)) {
              console.warn('Failed to fetch PR checks:', err)
            }
            setChecksError(checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo)))
            policyRef.current.fail()
            pollIntervalRef.current = nextChecksPollBackoffMs(pollIntervalRef.current, 'failed')
          }
        },
        () => {
          if (
            isCurrentAsyncResult(
              checksPanelAsyncResultKey(prCacheKey, branch, targetPRNumber, pr?.prRepo, pr?.headSha)
            )
          ) {
            setChecksLoading(false)
          }
        }
      )
    },
    []
  )

  const fetchGitLabDetails = useCallback(
    async ({
      mrNumberOverride,
      headShaOverride,
      projectRefOverride,
      commitAsCurrent = false,
      isRequestCurrent,
      background = false
    }: {
      mrNumberOverride?: number | null
      headShaOverride?: string | null
      projectRefOverride?: GitLabProjectRef
      commitAsCurrent?: boolean
      isRequestCurrent?: () => boolean
      /** A poll or tab entry: refused rather than booting a stopped WSL distro. */
      background?: boolean
    } = {}) => {
      const {
        activeGitLabReview,
        repo,
        branch,
        hostedReviewCacheKey,
        asyncResultKeyRef,
        activeWorktree,
        isCurrentAsyncResult,
        gitLabDetailReadOwnerKey,
        gitLabDetailReadOwnerRef,
        gitLabProjectRefRef,
        setChecks,
        setChecksError,
        setChecksLoading,
        setComments,
        setCommentsError,
        setCommentsLoading,
        setGitLabDetailLoadingOwnerKey,
        pollIntervalRef,
        prevChecksRef
      } = modelRef.current
      const targetMRNumber = mrNumberOverride ?? activeGitLabReview?.number ?? null
      // Why: the project must belong to the same review as the iid; a missing one stays out of the payload.
      const targetProjectRef =
        mrNumberOverride == null ? activeGitLabReview?.gitlabProject : projectRefOverride
      const targetHeadSha =
        headShaOverride === undefined ? (activeGitLabReview?.headSha ?? null) : headShaOverride
      if (!repo || !targetMRNumber) {
        return
      }
      const requestKey = checksPanelHostedReviewAsyncResultKey(
        hostedReviewCacheKey,
        branch,
        'gitlab',
        targetMRNumber,
        targetProjectRef,
        targetHeadSha
      )
      // Without commitAsCurrent the caller only reads for the selected review; skip a target the panel doesn't own.
      if (
        isRequestCurrent?.() === false ||
        (!commitAsCurrent && !isCurrentAsyncResult(requestKey))
      ) {
        return
      }
      // The model this request is routed from must be the committed owner's; a read routed from a
      // model that owner already replaced still goes out as before but can't publish or own loading.
      const owner = gitLabDetailReadOwnerRef.current
      const ticket = admitGitLabDetailRead(owner, gitLabDetailReadOwnerKey)
      if (ticket && commitAsCurrent) {
        asyncResultKeyRef.current = requestKey
      }
      if (ticket) {
        setChecksLoading(true)
        setCommentsLoading(true)
        setGitLabDetailLoadingOwnerKey(gitLabDetailReadOwnerKey)
      }
      // Only the latest read admitted for the live owner may publish; the caller's guards still apply.
      const canPublish = (): boolean =>
        ticket !== null &&
        isLatestGitLabDetailRead(owner, ticket) &&
        isRequestCurrent?.() !== false &&
        isCurrentAsyncResult(requestKey)
      const reportGitLabError = (err: unknown): void => {
        if (!canPublish()) {
          return
        }
        if (!isWslDistroNotRunningRefusal(err)) {
          console.warn('Failed to fetch GitLab MR checks:', err)
        }
        // One MR details request contains both pipeline and discussion; report failure for both.
        const message = checksPanelLoadErrorMessage(err, getRepoExecutionHostId(repo))
        setChecksError(message)
        setCommentsError(message)
        policyRef.current.fail()
        pollIntervalRef.current = nextChecksPollBackoffMs(pollIntervalRef.current, 'failed')
      }
      await runWithFinally(
        async () => {
          try {
            const details = await fetchGitLabMRDetailsForChecks({
              repoPath: repo.path,
              repoId: repo.id,
              iid: targetMRNumber,
              repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
              projectRef: targetProjectRef,
              background
            })
            if (!canPublish()) {
              return
            }
            if (details === null) {
              reportGitLabError(new Error('GitLab MR details are unavailable'))
              return
            }
            gitLabProjectRefRef.current = details.item.projectRef ?? null
            const result = gitLabPipelineJobsToPRChecks(details.pipelineJobs ?? [])
            const pipelineCheck = details.pipeline
              ? gitLabPipelineToPRCheck(
                  details.pipeline,
                  translate('auto.components.GitLabItemDialog.02cbe2de44', 'Pipeline'),
                  details.headSha
                )
              : null
            setChecks(result, pipelineCheck)
            setComments(gitLabMRCommentsToPRComments(details?.comments))
            const signature = policyRef.current.accept(result, pipelineCheck)
            pollIntervalRef.current = nextChecksPollBackoffMs(
              pollIntervalRef.current,
              signature === prevChecksRef.current ? 'unchanged' : 'changed'
            )
            prevChecksRef.current = signature
          } catch (err) {
            reportGitLabError(err)
          }
        },
        () => {
          // Loading belongs to the read that claimed it in its still-live owner, whether or not a
          // caller guard declined its publication; an older or replaced read never clears it.
          if (ticket && releaseGitLabDetailReadLoading(owner, ticket)) {
            setChecksLoading(false)
            setCommentsLoading(false)
            setGitLabDetailLoadingOwnerKey(null)
          }
        }
      )
    },
    []
  )

  useChecksDetailTimer({
    model,
    modelRef,
    policyRef,
    requestIdentity,
    fetchChecks,
    fetchGitLabDetails
  })

  return { fetchChecks, fetchGitLabDetails }
}

export type ChecksPanelPollingState = ReturnType<typeof useChecksPanelPolling>
