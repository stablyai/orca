import { useCallback, useMemo, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import {
  ChecksDetailPollingPolicy,
  nextChecksPollBackoffMs
} from '#shared/github/checks/checks-detail-polling-policy'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import {
  reviewRefreshIntervalMs,
  type PRAutoRefreshCadence
} from '#shared/source-control/hosted-review/review-refresh-policy'
import { useHostQuery } from '../../../query/host-query'
import {
  NO_SOURCE_CONTROL_SETTINGS_INPUT,
  sourceControlSettingsQuery
} from '../../settings/mobile-source-control-settings'
import {
  gitlabMrChecksQuery,
  NO_BRANCH,
  NO_CHECKS,
  NO_GITLAB_MR,
  NO_PR,
  prBranchReviewQuery,
  prChecksQuery,
  prDetailsQuery,
  type PrQueryScope
} from './mobile-pr-queries'
import { prSidebarResourceKey, type PrSidebarState } from './mobile-pr-sidebar-state'
import { usePrCommentPolling } from './comments/pr-comment-polling'

/** What is on screen: nothing to keep fresh, the PR and its checks, or its comments too. */
export type PrTabLive = false | 'checks' | 'details'

type Input = {
  queries: PrQueryScope | null
  state: PrSidebarState
  live: PrTabLive
  connected: boolean
  hasPendingCommentWrites?: () => boolean
}

type Cadence = {
  resource: string | null
  // The last checks read each step accounted for, so a re-render never counts one twice.
  dataAt: number
  errorAt: number
  backoffMs: number
  signature: string | null
  checks: readonly PRCheckDetail[] | null
  failed: boolean
}

const FIRST_BACKOFF_MS = 60_000
const REVALIDATION_RETRY_FLOOR_MS = 10_000
const NO_HOST = { hostId: '', client: null }
const NO_TARGET = { exec: 'local' as const }
const noPendingWrites = () => false
const selectPrAutoRefresh = (settings: { prAutoRefresh?: PRAutoRefreshCadence }) =>
  settings.prAutoRefresh ?? 'default'

function freshCadence(resource: string | null): Cadence {
  return {
    resource,
    dataAt: 0,
    errorAt: 0,
    backoffMs: FIRST_BACKOFF_MS,
    signature: null,
    checks: null,
    failed: false
  }
}

// Every checks read that lands feeds the backoff: unchanged checks slow it, changes reset it, a failure fails it.
function stepCadence(
  cadence: Cadence,
  read: { data: PRCheckDetail[] | undefined; dataAt: number; errorAt: number }
): Cadence {
  if (read.errorAt > cadence.errorAt && read.errorAt >= read.dataAt) {
    return {
      ...cadence,
      errorAt: read.errorAt,
      failed: true,
      backoffMs: nextChecksPollBackoffMs(cadence.backoffMs, 'failed')
    }
  }
  if (read.data && read.dataAt > cadence.dataAt) {
    const signature = new ChecksDetailPollingPolicy().accept(read.data)
    return {
      ...cadence,
      dataAt: read.dataAt,
      failed: false,
      checks: read.data,
      signature,
      backoffMs: nextChecksPollBackoffMs(
        cadence.backoffMs,
        signature === cadence.signature ? 'unchanged' : 'changed'
      )
    }
  }
  return cadence
}

function pollDelayMs(
  cadence: Cadence,
  state: PRInfo['state'],
  checksStatus: PRInfo['checksStatus'] | undefined,
  hostCadence: PRAutoRefreshCadence = 'default'
): number | null {
  const policy = new ChecksDetailPollingPolicy()
  if (cadence.failed) {
    policy.fail()
  } else if (cadence.checks) {
    policy.accept(cadence.checks)
  }
  // The host that reads the PR owns the cadence; the phone's timer follows it (and the host caps it).
  return policy.delayMs(state, checksStatus, cadence.backoffMs, hostCadence)
}

// Desktop's checks-panel cadence (shared policy): 1 min while open, backing off to 2 min when nothing
// changes and up to 15 min on failures, stopping once a merged PR's checks settle. It runs only while
// the PR is on screen, its route is focused, the host is connected and the app is in the foreground
// (TanStack's focus manager pauses intervals in the background). Elsewhere details follow the PR's updatedAt.
export function useMobilePrPolling({
  queries,
  state,
  live,
  connected,
  hasPendingCommentWrites = noPendingWrites
}: Input): {
  /** Polling is running for an open PR, so the screen can say "Live" instead of offering Refresh. */
  polling: boolean
} {
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )
  const pr = state.kind === 'ready' ? state.data.pr : null
  const watching = live !== false && focused && connected
  const running = watching && pr !== null && queries !== null
  // An agent or a teammate can open the branch's PR while the screen says there is none.
  const readsBranch = running || (watching && state.kind === 'none' && queries !== null)
  const host = queries?.host ?? NO_HOST
  const target = queries?.target ?? NO_TARGET

  // Each PR incarnation starts its own cadence, so a read for the last one cannot steer this one's.
  const isGitLab = state.kind === 'ready' && state.data.provider === 'gitlab'
  const resource =
    state.kind === 'ready'
      ? prSidebarResourceKey(state.data.pr, state.data.provider, state.data.gitlabProject)
      : null
  const [cadence, setCadence] = useState(() => freshCadence(resource))
  const current = cadence.resource === resource ? cadence : freshCadence(resource)
  const prState = pr?.state
  const checksStatus = pr?.checksStatus
  const hostSettings = useHostQuery(
    sourceControlSettingsQuery,
    host,
    { exec: target.exec },
    NO_SOURCE_CONTROL_SETTINGS_INPUT,
    { enabled: readsBranch, select: selectPrAutoRefresh }
  )
  const hostCadence = hostSettings.data ?? 'default'
  const delay = useMemo(
    () => (running && prState ? pollDelayMs(current, prState, checksStatus, hostCadence) : null),
    [running, current, prState, checksStatus, hostCadence]
  )
  const refetchInterval = delay ?? false
  const branchDelay = running
    ? delay
    : reviewRefreshIntervalMs({ hasReview: false, selected: true }, hostCadence)
  useHostQuery(prBranchReviewQuery, host, target, queries?.branchInput ?? NO_BRANCH, {
    enabled: readsBranch && queries?.branchInput != null,
    notifyOnChangeProps: [],
    // A host still revalidating the shown answer asks to be read again soon; "off" asks nothing.
    refetchInterval: (review) =>
      readsBranch && hostCadence !== 'off' && review?.retryAfterMs !== undefined
        ? Math.max(REVALIDATION_RETRY_FLOOR_MS, review.retryAfterMs)
        : (branchDelay ?? false)
  })
  // On from the start: turned on after a failed first read, it would ask again at once.
  const checksRead = useHostQuery(prChecksQuery, host, target, queries?.checksInput ?? NO_CHECKS, {
    enabled: watching && queries?.checksInput != null,
    refetchInterval
  })
  // Poll GitLab's lightweight checks query (skips diffs/approvals/reviewers); pause while the superset details query is fetching.
  const gitlabChecksRead = useHostQuery(
    gitlabMrChecksQuery,
    host,
    target,
    queries?.gitlabDetailsInput ?? NO_GITLAB_MR,
    {
      enabled:
        running &&
        isGitLab &&
        queries?.gitlabDetailsInput != null &&
        !queries.gitlabDetailsFetching,
      refetchInterval
    }
  )
  const showComments = running && !isGitLab && live === 'details' && queries?.detailsInput != null
  useHostQuery(prDetailsQuery, host, target, queries?.detailsInput ?? NO_PR, {
    enabled: showComments,
    notifyOnChangeProps: []
  })
  // Thread resolution and comment edits can leave the PR's updatedAt alone.
  usePrCommentPolling(
    host,
    target,
    queries?.detailsInput ?? NO_PR,
    showComments ? refetchInterval : false,
    hasPendingCommentWrites
  )
  const next = stepCadence(current, {
    data: isGitLab ? gitlabChecksRead.data?.checks : checksRead.data,
    dataAt: isGitLab ? gitlabChecksRead.dataUpdatedAt : checksRead.dataUpdatedAt,
    errorAt: isGitLab ? gitlabChecksRead.errorUpdatedAt : checksRead.errorUpdatedAt
  })
  if (next !== cadence) {
    setCadence(next)
  }

  return {
    polling: pr !== null && delay !== null && (pr.state === 'open' || pr.state === 'draft')
  }
}
