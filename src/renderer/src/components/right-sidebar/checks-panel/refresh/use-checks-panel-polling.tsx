import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getPRChecksCacheTtl } from '@/store/github/cache/cache-identity'
import { isFresh } from '@/store/github/cache/cache-policy'
import { inflightChecksRequests } from '@/store/github/requests/request-coordination'
import { useChecksDetailTimer } from './use-checks-detail-timer'
import {
  ChecksDetailPollingPolicy,
  nextChecksPollBackoffMs
} from '#shared/github/checks/checks-detail-polling-policy'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  gitLabPipelineJobsToPRChecks,
  gitLabPipelineToPRCheck
} from '#shared/source-control/checks/gitlab/gitlab-pipeline-checks'
import {
  checksPanelAsyncResultKey,
  checksPanelHostedReviewAsyncResultKey
} from './checks-panel-async-result-key'
import {
  fetchGitLabMRDetailsForChecks,
  gitLabDiscussionResolutionsInFlight,
  gitLabMRCommentsToPRComments,
  gitLabResolutionsSavedDuringReads
} from '../review-data/gitlab-review-client'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import { forgeOwnerHostIdForWorkspace } from '@/runtime/source-control/forge/forge-credential-target'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import type { GitLabProjectRef, GitLabWorkItemDetails } from '#shared/gitlab/gitlab-types'
import type { ChecksPanelGroups } from '../panel/panel-groups'

export type ChecksPanelPollingGroups = Pick<
  ChecksPanelGroups,
  | 'workspace'
  | 'panel'
  | 'checksRead'
  | 'commentsRead'
  | 'readTracking'
  | 'review'
  | 'eligibility'
  | 'activeRead'
>

export function useChecksPanelPolling(groups: ChecksPanelPollingGroups) {
  const { workspace, review, eligibility } = groups
  const groupsRef = useRef(groups)
  const [policy] = useState(() => new ChecksDetailPollingPolicy())
  const policyRef = useRef(policy)
  useEffect(() => {
    groupsRef.current = groups
  })
  const { branch, repo } = workspace
  const { activeGitLabReview, pr, prNumber, prCacheKey, hostedReviewCacheKey } = review
  const requestIdentity = JSON.stringify([
    repo?.id,
    repo?.path,
    repo?.executionHostId,
    repo?.connectionId,
    workspace.activeWorktree?.hostId,
    branch,
    activeGitLabReview ? 'gitlab' : eligibility.isGitHubPRCacheTarget ? 'github' : 'none',
    activeGitLabReview?.number ?? prNumber,
    activeGitLabReview?.headSha ?? pr?.headSha,
    activeGitLabReview?.gitlabProject?.host,
    activeGitLabReview?.gitlabProject?.path,
    pr?.prRepo?.owner,
    pr?.prRepo?.repo,
    pr?.prRepo?.host,
    activeGitLabReview ? hostedReviewCacheKey : prCacheKey
  ])
  const latestGitLabReadRef = useRef<{ key: string } | null>(null)
  const shownGitLabReadRef = useRef<{ key: string } | null>(null)
  const sameFlushGitLabReadRef = useRef<{
    key: string
    read: ReturnType<typeof fetchGitLabMRDetailsForChecks>
  } | null>(null)
  const { stateRequestKey } = groups.activeRead
  useEffect(() => {
    // Leaving a review invalidates its read even if the next review never starts one.
    if (latestGitLabReadRef.current?.key !== stateRequestKey) {
      latestGitLabReadRef.current = null
      shownGitLabReadRef.current = null
      sameFlushGitLabReadRef.current = null
    }
  }, [stateRequestKey])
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
      const { workspace, checksRead, readTracking, review, eligibility, activeRead } =
        groupsRef.current
      const { repo, branch } = workspace
      const { checksLoaded, setChecksLoading, setChecks, setChecksError } = checksRead
      const { pollIntervalRef, prevChecksRef } = readTracking
      const { fetchPRChecks } = appStoreActions
      const { prNumber, pr, prCacheKey } = review
      const { checksCacheKey, checksRequestCacheKey, isGitHubPRCacheTarget } = eligibility
      const { isCurrentAsyncResult } = activeRead
      const targetPRNumber = prNumberOverride ?? prNumber
      if (!repo || !targetPRNumber || (prNumberOverride == null && !isGitHubPRCacheTarget)) {
        return
      }
      const cached =
        prNumberOverride == null && checksCacheKey
          ? useAppStore.getState().checksCache[checksCacheKey]
          : undefined
      const hasInflightChecks =
        prNumberOverride == null &&
        Boolean(
          (checksRequestCacheKey && inflightChecksRequests.has(checksRequestCacheKey)) ||
          (checksCacheKey && inflightChecksRequests.has(checksCacheKey))
        )
      const willHitFreshCache =
        !force &&
        !hasInflightChecks &&
        isFresh(cached, getPRChecksCacheTtl(cached)) &&
        (!pr?.headSha || cached?.headSha === pr.headSha)
      const startedLoading = !checksLoaded || !willHitFreshCache
      if (startedLoading) {
        setChecksLoading(true)
      }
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
            startedLoading &&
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
      const { workspace, checksRead, commentsRead, readTracking, review, activeRead } =
        groupsRef.current
      const { repo, branch, activeWorktree } = workspace
      const { setChecks, setChecksError, setChecksLoading } = checksRead
      const { setComments, setCommentsError, setCommentsLoading } = commentsRead
      const { asyncResultKeyRef, gitLabProjectRefRef, pollIntervalRef, prevChecksRef } =
        readTracking
      const { activeGitLabReview, hostedReviewCacheKey } = review
      const { isCurrentAsyncResult } = activeRead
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
      if (commitAsCurrent) {
        asyncResultKeyRef.current = requestKey
      }
      const savedResolutions = new Map<string, boolean>()
      gitLabResolutionsSavedDuringReads.add(savedResolutions)
      const request = { key: requestKey }
      latestGitLabReadRef.current = request
      const ownsRead = (): boolean =>
        latestGitLabReadRef.current === request && isCurrentAsyncResult(requestKey)
      const canPublish = (): boolean => ownsRead() && isRequestCurrent?.() !== false
      const showComments = async (comments: GitLabWorkItemDetails['comments']): Promise<void> => {
        shownGitLabReadRef.current = request
        while (shownGitLabReadRef.current === request && isCurrentAsyncResult(requestKey)) {
          const { resolutions, nextAnswer } = gitLabDiscussionResolutionsInFlight()
          const changes = new Map([...savedResolutions, ...resolutions])
          setComments(gitLabMRCommentsToPRComments(comments, changes))
          if (resolutions.length === 0) {
            return
          }
          // Shown again after each answer, so a refused change goes back to what this reply says.
          await nextAnswer
        }
      }
      let shown: Promise<void> | undefined
      setChecksLoading(true)
      setCommentsLoading(true)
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
            const readArgs = {
              repoPath: repo.path,
              repoId: repo.id,
              iid: targetMRNumber,
              repoOwnerExecutionHostId: forgeOwnerHostIdForWorkspace(repo, activeWorktree),
              projectRef: targetProjectRef,
              background
            }
            const readKey = JSON.stringify(readArgs)
            const shared = background ? sameFlushGitLabReadRef.current : null
            const read =
              shared?.key === readKey ? shared.read : fetchGitLabMRDetailsForChecks(readArgs)
            if (background && read !== shared?.read) {
              // The timer and tab entry read in one effects flush; a later read must start fresh.
              sameFlushGitLabReadRef.current = { key: readKey, read }
              queueMicrotask(() => {
                sameFlushGitLabReadRef.current = null
              })
            }
            const details = await read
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
            shown = showComments(details.comments)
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
          void Promise.resolve(shown).then(() =>
            gitLabResolutionsSavedDuringReads.delete(savedResolutions)
          )
          if (ownsRead()) {
            setChecksLoading(false)
            setCommentsLoading(false)
          }
        }
      )
    },
    []
  )

  useChecksDetailTimer({
    groups,
    groupsRef,
    policyRef,
    requestIdentity,
    fetchChecks,
    fetchGitLabDetails
  })

  return { fetchChecks, fetchGitLabDetails }
}

export type ChecksPanelPollingState = ReturnType<typeof useChecksPanelPolling>
