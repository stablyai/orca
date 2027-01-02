import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { githubPRCommentsCacheKey } from '@/store/github/comments/pr-comment-cache'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import type { ChecksPanelGroups } from '../panel/panel-groups'

const CHECKS_POLL_MIN_MS = 30_000
const CHECKS_POLL_MAX_MS = 120_000

function checksSignature(checks: readonly PRCheckDetail[]): string {
  return JSON.stringify(checks.map((c) => `${c.name}:${c.status}:${c.conclusion}`))
}

/** Reads the refreshed PR's checks and comments; results land only while `isCurrent` holds. */
export function loadRefreshedPullRequestDetails(
  {
    checksRead,
    commentsRead,
    readTracking,
    eligibility
  }: Pick<ChecksPanelGroups, 'checksRead' | 'commentsRead' | 'readTracking' | 'eligibility'>,
  repo: NonNullable<ChecksPanelGroups['workspace']['repo']>,
  branch: string,
  refreshedPR: PRInfo,
  isCurrent: () => boolean,
  isCurrentComments: () => boolean = isCurrent
) {
  const { setChecks, setChecksError, setChecksLoading } = checksRead
  const { failCommentsRead, setComments, setCommentsLoading } = commentsRead
  const { pollIntervalRef, prevChecksRef } = readTracking
  const { fetchPRChecks, readPRComments: fetchPRComments } = appStoreActions
  const repoOptions = { repoId: repo.id, repoOwnerExecutionHostId: getRepoExecutionHostId(repo) }
  // Pass fresh headSha directly; the closure predates force-pushes and PR-number changes.
  const refreshedChecks = fetchPRChecks(
    repo.path,
    refreshedPR.number,
    branch,
    refreshedPR.headSha,
    refreshedPR.prRepo,
    {
      force: true,
      ...repoOptions,
      throwOnError: true,
      wakeWslDistro: true,
      userRefresh: true
    }
  ).then(
    (result) => {
      if (!isCurrent()) {
        return
      }
      setChecks(result)
      const signature = checksSignature(result)
      pollIntervalRef.current =
        signature === prevChecksRef.current
          ? Math.min(pollIntervalRef.current * 2, CHECKS_POLL_MAX_MS)
          : CHECKS_POLL_MIN_MS
      prevChecksRef.current = signature
    },
    (err) => {
      if (!isCurrent()) {
        return
      }
      console.warn('Failed to fetch PR checks:', err)
      setChecksError(checksPanelLoadErrorMessage(err, repoOptions.repoOwnerExecutionHostId))
    }
  )
  setChecksLoading(true)
  const generation = ++commentsRead.commentsLoadingGenerationRef.current
  setCommentsLoading(true)
  const refreshedCommentsCacheKey = githubPRCommentsCacheKey(
    repo,
    refreshedPR.number,
    refreshedPR.prRepo
  )
  const preserveCurrentComments = refreshedCommentsCacheKey === eligibility.commentsCacheKey
  const refreshedComments = fetchPRComments(repo.path, refreshedPR.number, {
    ...repoOptions,
    prRepo: refreshedPR.prRepo,
    userRefresh: true,
    wakeWslDistro: true
  }).then(
    (result) => {
      if (!isCurrent()) {
        return
      }
      if (result === null) {
        failCommentsRead({
          cacheKey: refreshedCommentsCacheKey,
          preserveCurrent: preserveCurrentComments
        })
      } else {
        setComments(result)
      }
    },
    (err) => {
      if (!isCurrent()) {
        return
      }
      console.warn('Failed to fetch PR comments:', err)
      failCommentsRead({
        cacheKey: refreshedCommentsCacheKey,
        error: checksPanelLoadErrorMessage(err, repoOptions.repoOwnerExecutionHostId),
        preserveCurrent: preserveCurrentComments
      })
    }
  )
  return Promise.all([
    refreshedChecks.finally(() => {
      if (isCurrent()) {
        setChecksLoading(false)
      }
    }),
    refreshedComments.finally(() => {
      if (isCurrentComments() && commentsRead.commentsLoadingGenerationRef.current === generation) {
        setCommentsLoading(false)
      }
    })
  ])
}
