import { useMemo } from 'react'
import type { HostQueryTarget } from '../../../query/host-query-key'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { GitStatusRead } from '../../changes/mobile-git-status-query'
import { useBranchBaseRefs } from '../../branches/use-branch-base-refs'
import { useMobileSourceControlSettings } from '../../settings/mobile-source-control-settings'
import { useShownReviewBase } from '../pull-request/use-shown-review-base'

/** What Review's branch compare is made against, so it matches the Changes list; `key` changes when that may move. */
export function useReviewCompareTarget({
  hostId,
  client,
  connState,
  target,
  statusRead
}: {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  target: HostQueryTarget
  statusRead: GitStatusRead | undefined
}) {
  const { compareAgainstUpstream } = useMobileSourceControlSettings(
    hostId,
    client,
    connState
  ).settings
  const review = useShownReviewBase(hostId, client, target, statusRead)
  const { baseReview } = useBranchBaseRefs({
    hostId,
    client,
    target,
    statusRead,
    compareAgainstUpstream,
    review,
    enabled: false
  })
  // Keeps its identity while neither part changes, so a build can tell whether it already used it.
  const compareTarget = useMemo(
    () => ({ compareAgainstUpstream, review }),
    [compareAgainstUpstream, review]
  )
  return {
    target: compareTarget,
    key: `${compareAgainstUpstream}\0${baseReview?.baseRefName ?? ''}`
  }
}
