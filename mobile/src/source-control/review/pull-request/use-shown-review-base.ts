import { useMemo } from 'react'
import type { SourceControlReviewBase } from '../../../../../src/shared/source-control/decisions/source-control-base-ref-resolution'
import { useHostQuery } from '../../../query/host-query'
import type { HostQueryTarget } from '../../../query/host-query-key'
import { useLastShownData } from '../../../query/use-last-shown-data'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { GitStatusRead } from '../../changes/mobile-git-status-query'
import { isSupportedPrPanelProvider } from './mobile-gitlab-mr-adapter'
import { hostedReviewProviderQuery, NO_BRANCH, prBranchReviewQuery } from './mobile-pr-queries'
import type { PrBranchReview } from './mobile-pr-sidebar-state'

const NO_PROVIDER_INPUT = {}
const CACHE_ONLY = { enabled: false }
const REVIEW_BASE_CACHE_ONLY = { ...CACHE_ONLY, select: selectReviewBase }

function selectReviewBase(review: PrBranchReview): SourceControlReviewBase | null {
  if (review.kind !== 'found') {
    return null
  }
  const { state, baseRefName, baseRemote } = review.pr
  if (review.provider === 'gitlab') {
    return { state, baseRefName }
  }
  // An older host does not name the remote, so its PRs keep the saved or default base.
  return { state, ...(baseRemote ? { baseRefName, baseRemote } : {}) }
}

/** The base of the branch's PR or MR as the PR panel last read it; sends no request of its own. */
export function useShownReviewBase(
  hostId: string,
  client: RpcClient | null,
  target: HostQueryTarget,
  statusRead: GitStatusRead | undefined
): SourceControlReviewBase | null {
  const host = useMemo(() => ({ hostId, client }), [hostId, client])
  const status = statusRead?.kind === 'ready' ? statusRead.status : null
  const provider = useHostQuery(
    hostedReviewProviderQuery,
    host,
    target,
    NO_PROVIDER_INPUT,
    CACHE_ONLY
  ).data
  const branch = status?.branch
  const review = useHostQuery(
    prBranchReviewQuery,
    host,
    target,
    branch && provider && isSupportedPrPanelProvider(provider)
      ? { branch, head: status.head ?? null, provider }
      : NO_BRANCH,
    REVIEW_BASE_CACHE_ONLY
  )
  // A new HEAD reads the PR under another key; its base holds until that read lands.
  const shown = useLastShownData(
    review.data,
    branch ? [hostId, target.exec, target.worktree, branch].join('\0') : null
  )
  const state = shown?.state
  const baseRefName = shown?.baseRefName
  const baseRemote = shown?.baseRemote
  return useMemo(
    () => (state ? { state, baseRefName, baseRemote } : null),
    [state, baseRefName, baseRemote]
  )
}
