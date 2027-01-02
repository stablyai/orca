import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure,
  type StructuredSessionOpenSource
} from '#shared/agent-session/view/open-structured-agent-session'
import {
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST
} from '../../../agents/mobile-agent-host-context'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileSessionRouteParams } from '../../mobile-session-route'
import { openMobileAgentMessageTerminal } from '../../tabs/mobile-agent-message-terminal'
import type { MobileGroupRoomTarget } from './mobile-group-member-room'
import { findWorkerPeer, sameWorkerConnection, type WorkerOrigin } from './mobile-worker-peer'
import { openMobileStructuredSession } from './open-mobile-structured-session'

type Destination =
  | { session: MobileSessionRouteParams & { paneKey: string }; redirected: boolean }
  | { room: MobileGroupRoomTarget; directHostId?: string }
  | { failure: StructuredSessionOpenFailure; redirected?: boolean; hostScope?: string }

type OpenFirstResult = Awaited<ReturnType<typeof openMobileStructuredSession>>

function workerHostScope(
  client: RpcClient,
  route: Pick<WorkerOrigin, 'hostId' | 'executionHost'>
): string | undefined {
  return client.getHostScope?.() ?? mobileAgentHostKey(route.hostId, route.executionHost)
}

function workerRemoteOwner(first: OpenFirstResult): {
  remote: boolean
  fingerprint: string | undefined
} {
  if (first.kind === 'failed' && first.failure.reason === 'unknown' && first.failure.pairedServer) {
    return { remote: true, fingerprint: first.failure.pairedServerFingerprint }
  }
  if (first.kind === 'terminal' && (first.environmentId || first.peerFingerprint)) {
    return { remote: true, fingerprint: first.environmentId ? first.peerFingerprint : undefined }
  }
  return { remote: false, fingerprint: undefined }
}

export async function openMobileWorkerSession(
  origin: WorkerOrigin & { client: RpcClient; current: () => boolean },
  source: Extract<StructuredSessionOpenSource, { kind: 'sender' }>
): Promise<Destination> {
  const deadline = Date.now() + 15_000
  const current = sameWorkerConnection(
    origin.client,
    () => origin.current() && Date.now() < deadline
  )
  const missing = { failure: { reason: 'unknown', beforeEffects: true } } as const
  const interrupted = { failure: { reason: 'unreachable', beforeEffects: false } } as const
  let redirected = false
  let hostScope = workerHostScope(origin.client, origin)
  try {
    const first = await openMobileStructuredSession({ client: origin.client, source, current })
    if (!current()) {
      return { ...interrupted, redirected, hostScope }
    }
    const { remote, fingerprint } = workerRemoteOwner(first)
    const peer =
      fingerprint && source.party.address.startsWith('dispatch:')
        ? await findWorkerPeer(origin, fingerprint, current, deadline)
        : null
    const client = peer?.client ?? origin.client
    const route = peer?.route ?? { hostId: origin.hostId, executionHost: origin.executionHost }
    redirected = !!peer
    hostScope = remote && !peer ? UNRESOLVED_MOBILE_AGENT_HOST : workerHostScope(client, route)
    const live = peer?.current ?? current
    if (!live()) {
      return { ...interrupted, redirected, hostScope }
    }
    // Only the dispatch address travels. Mail ids, handles and tab fallbacks belong to the first host.
    const result =
      peer && first.kind === 'failed'
        ? await openMobileStructuredSession({
            client,
            current: live,
            timeoutMs: deadline - Date.now(),
            source: {
              kind: 'sender',
              party: { address: source.party.address, orcaSessionId: null, terminalHandle: null },
              messageIds: []
            }
          })
        : first
    if (!live() || result.kind === 'superseded') {
      return { ...interrupted, redirected, hostScope }
    }
    if (result.kind === 'failed') {
      return { failure: result.failure, redirected, hostScope }
    }
    if (result.kind === 'room') {
      // Group routes cannot carry a verified relay peer.
      return peer?.route.executionHost
        ? { ...missing, redirected, hostScope }
        : { room: result, directHostId: peer?.route.hostId }
    }
    if (result.kind === 'opened') {
      const { sessionId, worktreeId } = result.target
      return { session: { ...route, worktreeId, paneKey: chatPaneKey(sessionId) }, redirected }
    }
    if ((result.environmentId || result.peerFingerprint) && (!peer || result !== first)) {
      return { ...missing, redirected, hostScope }
    }
    const terminal = await openMobileAgentMessageTerminal(client, result.handle, live, deadline)
    if (!live()) {
      return { ...interrupted, redirected, hostScope }
    }
    return 'failure' in terminal
      ? { ...terminal, redirected, hostScope }
      : { session: { ...route, ...terminal }, redirected }
  } catch (error) {
    return { failure: structuredSessionOpenFailure(error), redirected, hostScope }
  }
}
