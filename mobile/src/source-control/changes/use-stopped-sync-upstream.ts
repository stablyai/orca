import { useCallback, useState } from 'react'
import { shouldForcePushWithLeaseForUpstream } from '../../../../src/shared/git/remotes/git-upstream-status'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import type { HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  MobileGitStatusHostPayload,
  MobileGitUpstreamStatus
} from '../git/git-status-reply-schema'
import { gitUpstreamStatusRead } from '../git/mobile-git-read-operations'

type StoppedSync = { scope: string; upstream: MobileGitUpstreamStatus }
type ConfirmationInput = { read: number }

const NO_CONFIRMATION_INPUT: ConfirmationInput = { read: 0 }

type Params = {
  hostId: string
  client: RpcClient | null
  target: HostQueryTarget
  scope: string
  status: MobileGitStatusHostPayload | null
  statusReadAt: number
  statusFetching: boolean
  subscribed: boolean
  actionRunning: boolean
}

// 'fast' answers from the host's kept comparison; null means the host has none to give.
const stoppedSyncUpstreamQuery = defineHostQuery({
  family: 'git.stoppedSyncUpstream',
  staleTime: Infinity,
  gcTime: 60_000,
  fetch: async (
    client,
    target,
    _input: ConfirmationInput
  ): Promise<MobileGitUpstreamStatus | null> => {
    const reply = gitUpstreamStatusRead.interpret(
      await gitUpstreamStatusRead.request(client, {
        worktree: `id:${target.worktree ?? ''}`,
        divergedProbeMode: 'fast'
      })
    )
    return reply.accepted ? reply.value : null
  }
})

function describesStatus(
  compared: MobileGitUpstreamStatus,
  status: MobileGitStatusHostPayload
): boolean {
  const current = status.upstreamStatus
  return (
    current !== undefined &&
    // A host that sends its own verdict needs no kept one.
    current.behindCommitsArePatchEquivalent === undefined &&
    current.upstreamName === compared.upstreamName &&
    current.ahead === compared.ahead &&
    current.behind === compared.behind &&
    compared.headOid !== undefined &&
    compared.upstreamOid !== undefined &&
    compared.headOid === status.head
  )
}

function confirmsComparison(
  reply: MobileGitUpstreamStatus | null,
  compared: MobileGitUpstreamStatus
): boolean {
  return (
    reply !== null &&
    shouldForcePushWithLeaseForUpstream(reply) &&
    reply.upstreamName === compared.upstreamName &&
    reply.headOid === compared.headOid &&
    reply.upstreamOid === compared.upstreamOid
  )
}

// Dropped for good, never re-read: Sync turning into Force Push under a tap would push at once.
export function useStoppedSyncUpstream(params: Params) {
  const { hostId, client, target, scope, status, statusReadAt, actionRunning } = params
  const [stopped, setStopped] = useState<StoppedSync | null>(null)
  const kept = stopped?.scope === scope ? stopped : null
  const current = kept !== null && status !== null && describesStatus(kept.upstream, status)
  const confirmation = useHostQuery(
    stoppedSyncUpstreamQuery,
    { hostId, client },
    target,
    current ? { read: statusReadAt } : NO_CONFIRMATION_INPUT,
    {
      enabled: current && !params.statusFetching && !actionRunning,
      subscribed: params.subscribed
    }
  )
  const refuted =
    current &&
    (confirmation.isError ||
      (confirmation.data !== undefined && !confirmsComparison(confirmation.data, kept.upstream)))
  // An action reads status before it ends, so until then the status shown predates what it did.
  const outdated = kept !== null && status !== null && !actionRunning && (refuted || !current)
  if (stopped !== null && (kept === null || outdated)) {
    setStopped(null)
  }
  const keepStoppedSync = useCallback(
    (upstream: MobileGitUpstreamStatus) => setStopped({ scope, upstream }),
    [scope]
  )
  return {
    heldUpstreamStatus: current ? kept.upstream : undefined,
    heldUpstreamPending: current && (!confirmation.isSuccess || confirmation.isFetching),
    keepStoppedSync
  }
}
