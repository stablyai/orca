import { useMemo } from 'react'
import type { SourceControlReviewBase } from '../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { useHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import { useLastShownData } from '../../query/use-last-shown-data'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { GitStatusRead } from '../changes/mobile-git-status-query'
import {
  defaultBaseRefQuery,
  savedBaseRefsQuery,
  type DefaultBaseRefRead
} from './branch-base-queries'
import {
  mobileDefaultBaseRefNeed,
  resolveMobileBaseRefs,
  type MobileBranchCompareBases,
  type MobileBranchCompareTarget,
  type MobileSavedBaseRefs
} from './mobile-branch-base-ref'

const NO_INPUT = {}

type BranchBaseRefs = {
  // Null until the bases it depends on are read.
  compareBases: MobileBranchCompareBases | null
  // Undefined until its reads land.
  effectiveBaseRef: string | null | undefined
  reviewMovesBase: boolean | undefined
  error: string | null
}

const PENDING: BranchBaseRefs = {
  compareBases: null,
  effectiveBaseRef: undefined,
  reviewMovesBase: undefined,
  error: null
}

/** The bases of the branch a status read named, resolved apart from the compare so a review that moves none of them compares nothing again. */
export function useBranchBaseRefs({
  hostId,
  client,
  target,
  statusRead,
  compareAgainstUpstream,
  review,
  enabled,
  subscribed
}: {
  hostId: string
  client: RpcClient | null
  target: HostQueryTarget
  statusRead: GitStatusRead | undefined
  compareAgainstUpstream: boolean
  review: SourceControlReviewBase | null
  enabled: boolean
  subscribed?: boolean
}): BranchBaseRefs & {
  // The review once it is known to move the base, so one that leaves it alone reloads nothing.
  baseReview: SourceControlReviewBase | null
} {
  const status = statusRead?.kind === 'ready' ? statusRead.status : null
  const upstreamStatus = status?.upstreamStatus
  const upstreamName = upstreamStatus?.hasUpstream ? (upstreamStatus.upstreamName ?? null) : null
  const compare = useMemo(
    (): MobileBranchCompareTarget => ({ compareAgainstUpstream, upstreamName, review }),
    [compareAgainstUpstream, upstreamName, review]
  )
  const host = { hostId, client }
  const savedQuery = useHostQuery(
    savedBaseRefsQuery,
    host,
    target,
    { branch: status?.branch ?? null },
    { enabled, subscribed }
  )
  const saved =
    savedQuery.data?.complete === false && savedQuery.isFetching ? undefined : savedQuery.data
  const need = saved ? mobileDefaultBaseRefNeed(saved, compare) : 'none'
  const { data: defaultRead } = useHostQuery(defaultBaseRefQuery, host, target, NO_INPUT, {
    enabled: enabled && need !== 'none',
    subscribed
  })
  const refs = useMemo(
    () => (saved ? resolveBranchBaseRefs(saved, compare, need, defaultRead) : PENDING),
    [saved, compare, need, defaultRead]
  )
  // Bases being read again hold the last answers for the same branch and review.
  const scope = [
    hostId,
    target.exec,
    target.worktree,
    status?.branch,
    review?.state,
    review?.baseRefName
  ].join('\0')
  const effectiveBaseRef = useLastShownData(refs.effectiveBaseRef, scope)
  const reviewMovesBase = useLastShownData(refs.reviewMovesBase, scope)
  return { ...refs, effectiveBaseRef, baseReview: reviewMovesBase ? review : null }
}

function resolveBranchBaseRefs(
  saved: MobileSavedBaseRefs,
  compare: MobileBranchCompareTarget,
  need: ReturnType<typeof mobileDefaultBaseRefNeed>,
  defaultRead: DefaultBaseRefRead | undefined
): BranchBaseRefs {
  if (need === 'compare' && !defaultRead) {
    return PENDING
  }
  if (need === 'compare' && defaultRead?.error && !saved.worktreeBaseRef && !saved.repoBaseRef) {
    return { ...PENDING, effectiveBaseRef: null, error: defaultRead.error }
  }
  const { effectiveBaseRef, reviewMovesBase, ...compareBases } = resolveMobileBaseRefs(
    saved,
    compare,
    defaultRead?.baseRef ?? null
  )
  const settled = need === 'none' || defaultRead !== undefined
  return {
    compareBases,
    effectiveBaseRef: settled ? effectiveBaseRef : undefined,
    reviewMovesBase: settled ? reviewMovesBase : undefined,
    error: null
  }
}
