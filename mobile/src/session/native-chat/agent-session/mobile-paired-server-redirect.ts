// Cross-host redirect resolution on mobile when an orchestration party runs on a paired server
// (direct->relayed, relayed->direct boomerang, direct->direct by fingerprint, or 3-host relayed).
import type {
  StructuredSessionOpenFailure,
  StructuredSessionOpenResult,
  StructuredSessionOpenSource
} from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import { chatPaneKey } from '../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { openMobileAgentMessageTerminal } from '../../tabs/mobile-agent-message-terminal'
import { resolveMobilePairedRedirectTarget } from './mobile-paired-server-redirect-target'
import type { MobileGroupRoomTarget } from './mobile-group-member-room'
import { openMobileStructuredSession } from './open-mobile-structured-session'

export type MobileResolvedSessionHost = { hostId: string; executionHost?: ExecutionHostId }

export type MobilePairedRedirectContext = {
  hostId: string
  executionHost?: ExecutionHostId
  getAllClients: () => readonly { hostId: string; client: RpcClient }[]
}

export type MobilePairedRedirectTarget = MobileResolvedSessionHost & { client: RpcClient }

export type MobilePairedRedirectHop =
  | { kind: 'lookup'; pairedServer?: string; peerFingerprint?: string }
  | { kind: 'terminal'; handle: string; pairedServer: string; peerFingerprint?: string }

export type MobileSessionLocateOutcome =
  | { worktreeId: string; paneKey: string; resolvedHost?: MobileResolvedSessionHost }
  | { failure: StructuredSessionOpenFailure; resolvedHost?: MobileResolvedSessionHost }
  | { room: MobileGroupRoomTarget; resolvedHost?: MobileResolvedSessionHost }
  | { superseded: true }

const UNKNOWN_FAILURE: StructuredSessionOpenFailure = { reason: 'unknown', beforeEffects: true }

export { resolveMobilePairedRedirectTarget } from './mobile-paired-server-redirect-target'

/** Extracts a single cross-host redirect hop when the answering host places the party on a paired server. */
export function selectMobilePairedRedirect(
  result: StructuredSessionOpenResult
): MobilePairedRedirectHop | undefined {
  if (
    result.kind === 'failed' &&
    result.failure.reason === 'unknown' &&
    (result.failure.pairedServer || result.failure.pairedServerFingerprint)
  ) {
    return {
      kind: 'lookup',
      pairedServer: result.failure.pairedServer,
      peerFingerprint: result.failure.pairedServerFingerprint
    }
  }
  if (
    result.kind === 'terminal' &&
    typeof result.environmentId === 'string' &&
    result.environmentId
  ) {
    return {
      kind: 'terminal',
      handle: result.handle,
      pairedServer: result.environmentId,
      peerFingerprint: result.peerFingerprint
    }
  }
  return undefined
}

/** Opens a structured session or terminal on `client`, following at most one cross-host redirect hop. */
export async function openMobileStructuredSessionWithRedirect(args: {
  client: RpcClient
  source: StructuredSessionOpenSource
  current: () => boolean
  deadline: number
  hostContext?: MobilePairedRedirectContext
}): Promise<MobileSessionLocateOutcome> {
  const { client, source, current, deadline, hostContext } = args
  const withinDeadline = () => current() && Date.now() < deadline
  const first = await openMobileStructuredSession({ client, current: withinDeadline, source })
  if (first.kind === 'opened') {
    return { worktreeId: first.target.worktreeId, paneKey: chatPaneKey(first.target.sessionId) }
  }
  if (first.kind === 'room') {
    return { room: first }
  }
  if (first.kind === 'superseded') {
    return { superseded: true }
  }
  const hop = selectMobilePairedRedirect(first)
  if (!hop || !hostContext) {
    if (first.kind === 'terminal') {
      return await openMobileAgentMessageTerminal(client, first.handle, withinDeadline, deadline)
    }
    return first.kind === 'failed' ? { failure: first.failure } : { failure: UNKNOWN_FAILURE }
  }

  const target = await resolveMobilePairedRedirectTarget({ client, ...hostContext }, hop, {
    current: withinDeadline,
    deadline
  })
  if (!current()) {
    return { superseded: true }
  }
  if (!withinDeadline()) {
    return { failure: { reason: 'unreachable', beforeEffects: true } }
  }
  if (!target) {
    return first.kind === 'failed' ? { failure: first.failure } : { failure: UNKNOWN_FAILURE }
  }
  if (target.client.getState() !== 'connected') {
    return { failure: { reason: 'unreachable', beforeEffects: true }, resolvedHost: target }
  }
  const resolvedHost: MobileResolvedSessionHost = {
    hostId: target.hostId,
    ...(target.executionHost && target.executionHost !== LOCAL_EXECUTION_HOST_ID
      ? { executionHost: target.executionHost }
      : {})
  }
  if (hop.kind === 'terminal') {
    const terminal = await openMobileAgentMessageTerminal(
      target.client,
      hop.handle,
      withinDeadline,
      deadline
    )
    return { ...terminal, resolvedHost }
  }

  // Single-hop guard: never follow a second redirect from the target host.
  const second = await openMobileStructuredSession({
    client: target.client,
    current: withinDeadline,
    source
  })
  if (second.kind === 'opened') {
    return {
      worktreeId: second.target.worktreeId,
      paneKey: chatPaneKey(second.target.sessionId),
      resolvedHost
    }
  }
  if (second.kind === 'room') {
    return { room: second, resolvedHost }
  }
  if (second.kind === 'superseded') {
    return { superseded: true }
  }
  if (second.kind === 'terminal') {
    if (second.environmentId) {
      return { failure: UNKNOWN_FAILURE, resolvedHost }
    }
    const terminal = await openMobileAgentMessageTerminal(
      target.client,
      second.handle,
      withinDeadline,
      deadline
    )
    return { ...terminal, resolvedHost }
  }
  return second.kind === 'failed'
    ? { failure: second.failure, resolvedHost }
    : { failure: UNKNOWN_FAILURE, resolvedHost }
}
