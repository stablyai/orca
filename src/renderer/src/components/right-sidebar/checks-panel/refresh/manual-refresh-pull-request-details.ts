import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { checksPanelLoadErrorMessage } from '../review-data/checks-panel-forge-owner'
import type { ChecksPanelManualRefreshInput } from './manual-refresh-dependencies'

const CHECKS_POLL_MIN_MS = 30_000
const CHECKS_POLL_MAX_MS = 120_000

function checksSignature(checks: readonly PRCheckDetail[]): string {
  return JSON.stringify(checks.map((c) => `${c.name}:${c.status}:${c.conclusion}`))
}

/** Reads the refreshed PR's checks and comments; results land only while `isCurrent` holds. */
export function loadRefreshedPullRequestDetails(
  model: ChecksPanelManualRefreshInput,
  repo: NonNullable<ChecksPanelManualRefreshInput['repo']>,
  branch: string,
  refreshedPR: PRInfo,
  isCurrent: () => boolean
) {
  const {
    fetchPRChecks,
    fetchPRComments,
    pollIntervalRef,
    prevChecksRef,
    setChecks,
    setChecksError,
    setChecksLoading,
    setComments,
    setCommentsLoading
  } = model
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
  setCommentsLoading(true)
  const refreshedComments = fetchPRComments(repo.path, refreshedPR.number, {
    ...repoOptions,
    prRepo: refreshedPR.prRepo,
    userRefresh: true,
    wakeWslDistro: true
  }).then(
    (result) => {
      if (isCurrent()) {
        setComments(result)
      }
    },
    (err) => {
      if (!isCurrent()) {
        return
      }
      console.warn('Failed to fetch PR comments:', err)
      setComments(null)
    }
  )
  return Promise.all([
    refreshedChecks.finally(() => {
      if (isCurrent()) {
        setChecksLoading(false)
      }
    }),
    refreshedComments.finally(() => {
      if (isCurrent()) {
        setCommentsLoading(false)
      }
    })
  ])
}
