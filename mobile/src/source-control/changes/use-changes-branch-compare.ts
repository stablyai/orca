import { useCallback, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { markHostQueriesStale } from '../../query/host-event-router'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import { useLastShownData } from '../../query/use-last-shown-data'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markBranchBasesStale } from '../branches/branch-base-queries'
import type { MobileBranchCompareBases } from '../branches/mobile-branch-base-ref'
import {
  readBranchCompareForBases,
  type BranchCompareOutcome
} from '../branches/mobile-branch-compare-outcome'
import { useBranchBaseRefs } from '../branches/use-branch-base-refs'
import { useBranchCommitCount } from './last-branch-commits'
import { gitStatusQuery, type GitStatusRead } from './mobile-git-status-query'
import { isMobileFolderProjectStatus } from './mobile-status-read-error'
import type { MobileBranchCompareState } from './mobile-source-control-screen-state'

// `at`: the HEAD compared, or the status read when a host names none.
type ChangesCompareInput = { at: string | number } & MobileBranchCompareBases

const NO_COMPARE_INPUT: ChangesCompareInput = {
  at: '',
  compareBaseRef: null,
  missingReviewBaseFallback: null
}

const changesBranchCompareQuery = defineHostQuery<ChangesCompareInput, BranchCompareOutcome>({
  family: 'git.changesBranchCompare',
  staleTime: ({ state: { data }, queryKey }) => {
    if (data?.kind !== 'ready') {
      return data?.kind === 'failed' ? 0 : 60_000
    }
    const { status, headOid } = data.result.summary
    const { at } = queryKey[4]
    // HEAD can move between the status and the compare; that answer is not this HEAD's to keep.
    return status !== 'ready' || (typeof at === 'string' && headOid !== at) ? 0 : 60_000
  },
  // Staging signals as a moved base does, so while files are staged the compare is read at most this often.
  signal: { ...gitStatusQuery.signal, events: ['gitStatusChanged'], floorMs: 10_000 },
  fetch: (client, target, input) => readBranchCompareForBases(client, target.worktree ?? '', input)
})

/** Holds the compare whose files Changes lists, for the diff a tap on one of them opens. */
export const shownCompareKey = (hostId: string, target: HostQueryTarget) =>
  hostQueryKey(hostId, 'git.shownBranchCompare', target, {})

/** What Changes shows of the branch beyond the working tree: its compare, its bases and its commit count. */
export function useChangesBranchCompare({
  hostId,
  client,
  connState,
  target,
  statusRead,
  statusReadAt,
  statusFetching,
  compareAgainstUpstream,
  review,
  focused,
  statusIdentityKey
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  target: HostQueryTarget
  statusRead: GitStatusRead | undefined
  statusReadAt: number
  statusFetching: boolean
  compareAgainstUpstream: boolean
  review: SourceControlReviewBase | null
  focused: boolean
  statusIdentityKey: string
}) {
  const queryClient = useQueryClient()
  const host = { hostId, client }
  const status = statusRead?.kind === 'ready' ? statusRead.status : null
  const folderProject = isMobileFolderProjectStatus(status)
  // A status read in flight may name another HEAD, so the compare waits for it.
  const enabled = status !== null && !folderProject && !statusFetching && connState === 'connected'
  const { compareBases, effectiveBaseRef, baseReview, error } = useBranchBaseRefs({
    hostId,
    client,
    target,
    statusRead,
    compareAgainstUpstream,
    review,
    enabled,
    subscribed: focused
  })
  const compareQuery = useHostQuery(
    changesBranchCompareQuery,
    host,
    target,
    compareBases ? { at: status?.head ?? statusReadAt, ...compareBases } : NO_COMPARE_INPUT,
    { enabled: enabled && compareBases !== null, subscribed: focused }
  )
  const outcome = useMemo(
    (): BranchCompareOutcome | undefined =>
      error === null ? compareQuery.data : { kind: 'failed', message: error },
    [compareQuery.data, error]
  )
  // A status that could not be read has not moved the branch.
  const branch = useLastShownData(
    status && status.readError === undefined ? (status.branch ?? '') : undefined,
    statusIdentityKey
  )
  const branchScope = [statusIdentityKey, branch, compareAgainstUpstream].join('\0')
  const shownBases = useLastShownData(compareBases ?? undefined, branchScope)
  // Files of another branch or base would open as this checkout's.
  const compareScope = [
    branchScope,
    shownBases?.compareBaseRef,
    shownBases?.missingReviewBaseFallback
  ].join('\0')
  const attempt = useLastShownData(outcome, compareScope)
  const compared = compareQuery.data?.kind === 'ready' ? compareQuery.data.result : undefined
  // Clearing ready state on a failed or unsupported compare would claim No Changes despite retained branch commits.
  const readyCompare = useLastShownData(compared, compareScope)
  useEffect(() => {
    if (readyCompare) {
      queryClient.setQueryData(shownCompareKey(hostId, target), readyCompare)
    }
  }, [hostId, queryClient, readyCompare, target])
  const branchCompareState = useMemo((): MobileBranchCompareState => {
    if (folderProject) {
      return { kind: 'idle' }
    }
    if (readyCompare) {
      return { kind: 'ready', result: readyCompare }
    }
    if (enabled && outcome === undefined) {
      return { kind: 'loading' }
    }
    return attempt?.kind === 'failed'
      ? { kind: 'error', message: attempt.message }
      : { kind: 'idle' }
  }, [attempt, enabled, folderProject, outcome, readyCompare])

  const commitCount = useBranchCommitCount({
    host,
    target,
    branch: status?.branch ?? null,
    compared: compared?.summary.commitsAhead,
    shown: readyCompare?.summary.commitsAhead
  })

  /** For a base that can move while HEAD stays; the compare is read again with the next status. */
  const markCompareStale = useCallback(
    (basesToo = false) => {
      markHostQueriesStale(queryClient, hostId, changesBranchCompareQuery.family, target)
      if (basesToo) {
        markBranchBasesStale(queryClient, hostId, target)
      }
    },
    [hostId, queryClient, target]
  )

  return {
    folderProject,
    branchCompareState,
    commitCount,
    baseReview,
    rebaseBaseRef: effectiveBaseRef ?? null,
    markCompareStale
  }
}
