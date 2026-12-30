import { useMemo } from 'react'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import { useLastShownData } from '../../query/use-last-shown-data'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  mobileDefaultBaseRefNeed,
  readMobileDefaultBaseRef,
  readMobileSavedBaseRefs,
  resolveMobileBaseRefs,
  type MobileBranchCompareBases,
  type MobileBranchCompareTarget,
  type MobileSavedBaseRefs
} from '../branches/mobile-branch-base-ref'
import { branchCompareFailureMessage } from '../branches/mobile-branch-compare-outcome'
import type { GitStatusRead } from './mobile-git-status-query'

// The status read these bases belong to; Review finds them here without a request.
type BaseRefsInput = { read: number }

const changesSavedBaseRefsQuery = defineHostQuery<BaseRefsInput, MobileSavedBaseRefs>({
  family: 'git.changesSavedBaseRefs',
  staleTime: (query) => (query.state.data?.complete === false ? 0 : Infinity),
  gcTime: 60_000,
  fetch: (client, target) => readMobileSavedBaseRefs(client, target.worktree ?? '')
})

// `unread`: a null ref is unknown rather than none.
type DefaultBaseRefRead = { ref: string | null; unread: boolean; error: string | null }

const changesDefaultBaseRefQuery = defineHostQuery<BaseRefsInput, DefaultBaseRefRead>({
  family: 'git.changesDefaultBaseRef',
  staleTime: (query) => (query.state.data?.error ? 0 : Infinity),
  gcTime: 60_000,
  fetch: (client, target) =>
    readMobileDefaultBaseRef(client, target.worktree ?? '').then(
      ({ baseRef, refused }) => ({ ref: baseRef, unread: refused, error: null }),
      (error: unknown) => ({
        ref: null,
        unread: true,
        error: branchCompareFailureMessage(error)
      })
    )
})

type ChangesBaseRefs = {
  // Null until the bases it depends on are read.
  compareBases: MobileBranchCompareBases | null
  // Undefined until its reads land.
  effectiveBaseRef: string | null | undefined
  reviewMovesBase: boolean | undefined
  error: string | null
}

const PENDING: ChangesBaseRefs = {
  compareBases: null,
  effectiveBaseRef: undefined,
  reviewMovesBase: undefined,
  error: null
}

/** The bases of one status read, resolved apart from the compare so a review that moves none of them compares nothing again. */
export function useChangesBaseRefs({
  hostId,
  client,
  target,
  statusRead,
  statusReadAt,
  compareAgainstUpstream,
  review,
  enabled,
  subscribed
}: {
  hostId: string
  client: RpcClient | null
  target: HostQueryTarget
  statusRead: GitStatusRead | undefined
  statusReadAt: number
  compareAgainstUpstream: boolean
  review: SourceControlReviewBase | null
  enabled: boolean
  subscribed?: boolean
}): ChangesBaseRefs & {
  // The review once it is known to move the base, so one that leaves it alone reloads nothing.
  baseReview: SourceControlReviewBase | null
  // Changes with the branch or its compare base, so a compare is never shown for another one.
  compareScope: string
} {
  const status = statusRead?.kind === 'ready' ? statusRead.status : null
  const upstreamStatus = status?.upstreamStatus
  const upstreamName = upstreamStatus?.hasUpstream ? (upstreamStatus.upstreamName ?? null) : null
  const compare = useMemo(
    (): MobileBranchCompareTarget => ({ compareAgainstUpstream, upstreamName, review }),
    [compareAgainstUpstream, upstreamName, review]
  )
  const host = { hostId, client }
  const input = { read: statusReadAt }
  const savedQuery = useHostQuery(changesSavedBaseRefsQuery, host, target, input, {
    enabled,
    subscribed
  })
  const saved =
    savedQuery.data?.complete === false && savedQuery.isFetching ? undefined : savedQuery.data
  const need = saved ? mobileDefaultBaseRefNeed(saved, compare) : 'none'
  const { data: defaultRead } = useHostQuery(changesDefaultBaseRefQuery, host, target, input, {
    enabled: enabled && need !== 'none',
    subscribed
  })
  const refs = useMemo(
    () => (saved ? resolveChangesBaseRefs(saved, compare, need, defaultRead) : PENDING),
    [saved, compare, need, defaultRead]
  )
  // A new status read holds the last answers for the same branch and review until its own bases land.
  const workspaceScope = [hostId, target.exec, target.worktree].join('\0')
  const scope = [workspaceScope, status?.branch, review?.state, review?.baseRefName].join('\0')
  const effectiveBaseRef = useLastShownData(refs.effectiveBaseRef, scope)
  const reviewMovesBase = useLastShownData(refs.reviewMovesBase, scope)
  // A branch or base that could not be read has not moved; a detached HEAD has.
  const branchUnread = !status || (status.readError !== undefined && !status.branch && !status.head)
  const compareBranch = useLastShownData(
    branchUnread ? undefined : (status.branch ?? ''),
    workspaceScope
  )
  const compareBranchScope = [workspaceScope, compareBranch].join('\0')
  const basesRead =
    saved !== undefined &&
    !branchUnread &&
    readSettlesCompare(saved, need, defaultRead, status.readError !== undefined)
  // A failed status read loses the upstream, but the review is read apart from it.
  const knownUpstream = useLastShownData(
    status && status.readError === undefined ? (upstreamName ?? '') : undefined,
    compareBranchScope
  )
  const baseInputs = useLastShownData(
    branchUnread
      ? undefined
      : [review?.state, review?.baseRefName, compareAgainstUpstream && knownUpstream].join('\0'),
    compareBranchScope
  )
  const knownBases = useLastShownData(
    basesRead ? (refs.compareBases ?? undefined) : undefined,
    [compareBranchScope, compareAgainstUpstream, baseInputs].join('\0')
  )
  // A partial read that settles nothing cannot say the base moved; a new review, upstream or setting can.
  const compareBases = refs.compareBases && (knownBases ?? refs.compareBases)
  const shownBases = useLastShownData(
    compareBases ?? undefined,
    [compareBranchScope, compareAgainstUpstream].join('\0')
  )
  return {
    ...refs,
    compareBases,
    effectiveBaseRef,
    baseReview: reviewMovesBase ? review : null,
    compareScope: [
      compareBranchScope,
      shownBases?.compareBaseRef,
      shownBases?.missingReviewBaseFallback
    ].join('\0')
  }
}

function readSettlesCompare(
  saved: MobileSavedBaseRefs,
  need: ReturnType<typeof mobileDefaultBaseRefNeed>,
  defaultRead: DefaultBaseRefRead | undefined,
  statusFailed: boolean
): boolean {
  // This workspace base wins over the repo base, the default and the upstream, so losing those changes nothing.
  if (need !== 'compare' && saved.worktreeBaseRef) {
    return true
  }
  return !statusFailed && saved.complete && !(need === 'compare' && defaultRead?.unread)
}

function resolveChangesBaseRefs(
  saved: MobileSavedBaseRefs,
  compare: MobileBranchCompareTarget,
  need: ReturnType<typeof mobileDefaultBaseRefNeed>,
  defaultRead: DefaultBaseRefRead | undefined
): ChangesBaseRefs {
  if (need === 'compare' && !defaultRead) {
    return PENDING
  }
  if (need === 'compare' && defaultRead?.error && !saved.worktreeBaseRef && !saved.repoBaseRef) {
    return { ...PENDING, effectiveBaseRef: null, error: defaultRead.error }
  }
  const { effectiveBaseRef, reviewMovesBase, ...compareBases } = resolveMobileBaseRefs(
    saved,
    compare,
    defaultRead?.ref ?? null
  )
  const settled = need === 'none' || defaultRead !== undefined
  return {
    compareBases,
    effectiveBaseRef: settled ? effectiveBaseRef : undefined,
    reviewMovesBase: settled ? reviewMovesBase : undefined,
    error: null
  }
}
