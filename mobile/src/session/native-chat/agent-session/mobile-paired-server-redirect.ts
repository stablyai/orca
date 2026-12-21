// Cross-host redirect resolution on mobile when an orchestration party runs on a paired server
// (direct->relayed, relayed->direct boomerang, direct->direct by fingerprint, or 3-host relayed).
import type {
  StructuredSessionOpenFailure,
  StructuredSessionOpenResult,
  StructuredSessionOpenSource
} from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import { mapWithConcurrency } from '../../../../../src/shared/concurrency/map-with-concurrency'
import { chatPaneKey } from '../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  sendHostStatusRead
} from '../../../query/host-status-query'
import { readWhileBotLinkConnected } from '../../../bots/bot-link-connection-read'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { relayHostsFeed } from '../../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../../worktree/execution-hosts/server-route-rpc-client'
import { openMobileAgentMessageTerminal } from '../../tabs/mobile-agent-message-terminal'
import { openMobileStructuredSession } from './open-mobile-structured-session'

export type MobileResolvedSessionHost = { hostId: string; executionHost?: ExecutionHostId }

export type MobilePairedRedirectContext = {
  hostId: string
  executionHost?: ExecutionHostId
  getAllClients: () => readonly { hostId: string; client: RpcClient }[]
}

export type MobilePairedRedirectTarget = MobileResolvedSessionHost & {
  client: RpcClient
  generation: number | undefined
}

export type MobilePairedRedirectHop =
  | { kind: 'lookup'; pairedServer?: string; peerFingerprint?: string }
  | { kind: 'terminal'; handle: string; pairedServer: string; peerFingerprint?: string }

export type MobileSessionLocateOutcome =
  | { worktreeId: string; paneKey: string; resolvedHost?: MobileResolvedSessionHost }
  | { failure: StructuredSessionOpenFailure; resolvedHost?: MobileResolvedSessionHost }
  | { superseded: true }

const FINGERPRINT_PROBE_TIMEOUT_MS = 3_000
const UNKNOWN_FAILURE: StructuredSessionOpenFailure = { reason: 'unknown', beforeEffects: true }

const isLocalExecutionHost = (executionHost: ExecutionHostId | undefined): boolean =>
  !executionHost || executionHost === LOCAL_EXECUTION_HOST_ID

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

async function readClientPeerFingerprint(
  client: RpcClient,
  current: () => boolean,
  deadline: number
): Promise<string | undefined> {
  if (!current() || client.getState() !== 'connected' || Date.now() >= deadline) {
    return undefined
  }
  const cached = connectionHostStatus(client)?.status.peerFingerprint
  if (cached) {
    return cached
  }
  const generation = client.getGeneration?.()
  try {
    const timeoutMs = Math.min(FINGERPRINT_PROBE_TIMEOUT_MS, deadline - Date.now())
    const reply = await readWhileBotLinkConnected(
      client,
      () =>
        sendHostStatusRead(client, {
          timeoutMs,
          failWhenDisconnected: true
        }),
      { timeoutMs }
    )
    return current() && client.getGeneration?.() === generation
      ? decodeHostStatusReply(reply)?.status?.peerFingerprint || undefined
      : undefined
  } catch {
    return undefined
  }
}

/** Environment IDs belong to the answering desktop. A supplied peer identity must match. */
export async function resolveMobilePairedRedirectTarget(
  origin: { client: RpcClient } & MobilePairedRedirectContext,
  hop: MobilePairedRedirectHop,
  options: { current: () => boolean; deadline: number }
): Promise<MobilePairedRedirectTarget | null> {
  if (!hop.peerFingerprint && !hop.pairedServer) {
    return null
  }
  const current = () => options.current() && Date.now() < options.deadline
  const direct = origin.getAllClients().filter((entry) => entry.client.getState() === 'connected')
  const originLocal = isLocalExecutionHost(origin.executionHost)
  if (hop.peerFingerprint) {
    const matches = await mapWithConcurrency(direct, 4, async (entry) => {
      if (entry.hostId === origin.hostId && originLocal) {
        return null
      }
      const generation = entry.client.getGeneration?.()
      const fingerprint = await readClientPeerFingerprint(entry.client, current, options.deadline)
      return fingerprint === hop.peerFingerprint &&
        current() &&
        entry.client.getGeneration?.() === generation
        ? { ...entry, generation }
        : null
    })
    const match = matches.find((entry) => entry !== null)
    if (match) {
      return match
    }
  }
  for (const entry of direct) {
    if (!current()) {
      return null
    }
    // Without a fingerprint, only the answering desktop's environment ID is meaningful.
    if (!hop.peerFingerprint && (!originLocal || entry.hostId !== origin.hostId)) {
      continue
    }
    const generation = entry.client.getGeneration?.()
    const sameConnection = () =>
      current() &&
      entry.client.getState() === 'connected' &&
      entry.client.getGeneration?.() === generation
    const feed = relayHostsFeed(entry.client)
    const hosts = await readWhileBotLinkConnected(entry.client, () => feed.readAll(), {
      timeoutMs: Math.min(FINGERPRINT_PROBE_TIMEOUT_MS, options.deadline - Date.now())
    }).catch(() => null)
    if (!sameConnection()) {
      continue
    }
    for (const host of hosts ?? []) {
      if (!sameConnection()) {
        break
      }
      if (
        host.relay !== 'ready' ||
        (entry.hostId === origin.hostId && host.hostId === origin.executionHost)
      ) {
        continue
      }
      if (
        !hop.peerFingerprint &&
        host.hostId !== toRuntimeExecutionHostId(hop.pairedServer ?? '')
      ) {
        continue
      }
      const routed = serverRouteRpcClient(entry.client, host.hostId)
      const routedGeneration = routed.getGeneration?.()
      if (
        hop.peerFingerprint &&
        (await readClientPeerFingerprint(routed, sameConnection, options.deadline)) !==
          hop.peerFingerprint
      ) {
        continue
      }
      if (
        sameConnection() &&
        routed.getState() === 'connected' &&
        routed.getGeneration?.() === routedGeneration
      ) {
        return {
          hostId: entry.hostId,
          executionHost: host.hostId,
          client: routed,
          generation: routedGeneration
        }
      }
    }
  }
  return null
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
  const originHost = hostContext
    ? { hostId: hostContext.hostId, executionHost: hostContext.executionHost }
    : undefined
  const cancelled = (resolvedHost?: MobileResolvedSessionHost): MobileSessionLocateOutcome =>
    current()
      ? { failure: { reason: 'unreachable', beforeEffects: false }, resolvedHost }
      : { superseded: true }
  const withinDeadline = () => current() && Date.now() < deadline
  const generation = client.getGeneration?.()
  const originCurrent = () =>
    withinDeadline() && client.getState() === 'connected' && client.getGeneration?.() === generation
  const first = await openMobileStructuredSession({ client, current: originCurrent, source })
  if (!originCurrent() || first.kind === 'superseded') {
    return cancelled()
  }
  if (first.kind === 'opened') {
    return {
      worktreeId: first.target.worktreeId,
      paneKey: chatPaneKey(first.target.sessionId),
      resolvedHost: originHost
    }
  }
  const hop = selectMobilePairedRedirect(first)
  if (!hop || !hostContext) {
    if (first.kind === 'terminal' && !hop) {
      const terminal = await openMobileAgentMessageTerminal(
        client,
        first.handle,
        withinDeadline,
        deadline
      )
      return 'failure' in terminal ? terminal : { ...terminal, resolvedHost: originHost }
    }
    return first.kind === 'failed' ? { failure: first.failure } : { failure: UNKNOWN_FAILURE }
  }

  const target = await resolveMobilePairedRedirectTarget({ client, ...hostContext }, hop, {
    current: originCurrent,
    deadline
  })
  if (!originCurrent()) {
    return cancelled()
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
  const targetGeneration = target.generation
  const targetCurrent = () =>
    originCurrent() &&
    target.client.getState() === 'connected' &&
    target.client.getGeneration?.() === targetGeneration
  if (hop.kind === 'terminal') {
    const terminal = await openMobileAgentMessageTerminal(
      target.client,
      hop.handle,
      targetCurrent,
      deadline
    )
    return targetCurrent() ? { ...terminal, resolvedHost } : cancelled(resolvedHost)
  }

  // Single-hop guard: never follow a second redirect from the target host.
  const second = await openMobileStructuredSession({
    client: target.client,
    current: targetCurrent,
    source: source.kind === 'sender' ? { ...source, fallback: undefined } : source
  })
  if (!targetCurrent() || second.kind === 'superseded') {
    return cancelled(resolvedHost)
  }
  if (second.kind === 'opened') {
    return {
      worktreeId: second.target.worktreeId,
      paneKey: chatPaneKey(second.target.sessionId),
      resolvedHost
    }
  }
  if (second.kind === 'terminal') {
    if (second.environmentId) {
      return { failure: UNKNOWN_FAILURE, resolvedHost }
    }
    const terminal = await openMobileAgentMessageTerminal(
      target.client,
      second.handle,
      targetCurrent,
      deadline
    )
    return targetCurrent() ? { ...terminal, resolvedHost } : cancelled(resolvedHost)
  }
  return second.kind === 'failed'
    ? { failure: second.failure, resolvedHost }
    : { failure: UNKNOWN_FAILURE, resolvedHost }
}
