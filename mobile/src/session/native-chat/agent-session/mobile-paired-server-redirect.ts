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
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  sendHostStatusRead
} from '../../../query/host-status-query'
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

export type MobilePairedRedirectTarget = MobileResolvedSessionHost & { client: RpcClient }

export type MobilePairedRedirectHop =
  | { kind: 'lookup'; pairedServer?: string; peerFingerprint?: string }
  | { kind: 'terminal'; handle: string; pairedServer: string; peerFingerprint?: string }

export type MobileSessionLocateOutcome =
  | { worktreeId: string; paneKey: string; resolvedHost?: MobileResolvedSessionHost }
  | { failure: StructuredSessionOpenFailure; resolvedHost?: MobileResolvedSessionHost }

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
  timeoutMs: number
): Promise<string | undefined> {
  const cached = connectionHostStatus(client)?.status.peerFingerprint
  if (cached) {
    return cached
  }
  if (timeoutMs <= 0 || client.getState() !== 'connected') {
    return undefined
  }
  try {
    const reply = await sendHostStatusRead(client, {
      timeoutMs: Math.min(FINGERPRINT_PROBE_TIMEOUT_MS, timeoutMs),
      failWhenDisconnected: true
    })
    return decodeHostStatusReply(reply)?.status?.peerFingerprint || undefined
  } catch {
    return undefined
  }
}

async function matchDirectClientByFingerprint(
  candidates: readonly { hostId: string; client: RpcClient }[],
  peerFingerprint: string,
  deadline: number
): Promise<MobilePairedRedirectTarget | null> {
  const uncached: { hostId: string; client: RpcClient }[] = []
  for (const entry of candidates) {
    const cached = connectionHostStatus(entry.client)?.status.peerFingerprint
    if (cached === peerFingerprint) {
      return { hostId: entry.hostId, client: entry.client }
    }
    if (!cached) {
      uncached.push(entry)
    }
  }
  if (uncached.length === 0) {
    return null
  }
  const remaining = deadline - Date.now()
  const probes = await Promise.all(
    uncached.map(async (entry) => ({
      entry,
      fingerprint: await readClientPeerFingerprint(entry.client, remaining)
    }))
  )
  const matched = probes.find((probe) => probe.fingerprint === peerFingerprint)
  return matched ? { hostId: matched.entry.hostId, client: matched.entry.client } : null
}

async function matchRelayedServerByFingerprint(
  directClients: readonly { hostId: string; client: RpcClient }[],
  origin: { hostId: string; executionHost?: ExecutionHostId },
  peerFingerprint: string,
  deadline: number
): Promise<MobilePairedRedirectTarget | null> {
  for (const direct of directClients) {
    if (direct.client.getState() !== 'connected') {
      continue
    }
    const feed = relayHostsFeed(direct.client)
    const hosts = await feed.readAll().catch(() => feed.getAllSnapshot())
    const candidates = hosts?.filter(
      (host) =>
        host.relay === 'ready' &&
        !(direct.hostId === origin.hostId && host.hostId === origin.executionHost)
    )
    if (!candidates?.length) {
      continue
    }
    const remaining = deadline - Date.now()
    const probes = await Promise.all(
      candidates.map(async (host) => {
        const routed = serverRouteRpcClient(direct.client, host.hostId)
        return { host, routed, fingerprint: await readClientPeerFingerprint(routed, remaining) }
      })
    )
    const matched = probes.find((probe) => probe.fingerprint === peerFingerprint)
    if (matched) {
      return { hostId: direct.hostId, executionHost: matched.host.hostId, client: matched.routed }
    }
  }
  return null
}

/** Resolves a paired-server redirect hop to a reachable mobile RpcClient and its route coordinates. */
export async function resolveMobilePairedRedirectTarget(
  origin: { client: RpcClient } & MobilePairedRedirectContext,
  hop: MobilePairedRedirectHop,
  options: { current: () => boolean; deadline: number }
): Promise<MobilePairedRedirectTarget | null> {
  const originLocal = isLocalExecutionHost(origin.executionHost)
  const orderedDirect = [...origin.getAllClients()]
    .filter((entry) => entry.client.getState() === 'connected')
    .sort((a, b) => Number(b.hostId === origin.hostId) - Number(a.hostId === origin.hostId))

  if (hop.peerFingerprint) {
    const directCandidates = orderedDirect.filter(
      (entry) => !(entry.hostId === origin.hostId && originLocal)
    )
    const directMatch = await matchDirectClientByFingerprint(
      directCandidates,
      hop.peerFingerprint,
      options.deadline
    )
    if (!options.current()) {
      return null
    }
    if (directMatch) {
      return directMatch
    }
    if (originLocal && hop.pairedServer) {
      const executionHost = toRuntimeExecutionHostId(hop.pairedServer)
      return {
        hostId: origin.hostId,
        executionHost,
        client: serverRouteRpcClient(origin.client, executionHost)
      }
    }
    if (!originLocal) {
      const relayedMatch = await matchRelayedServerByFingerprint(
        orderedDirect,
        origin,
        hop.peerFingerprint,
        options.deadline
      )
      return options.current() ? relayedMatch : null
    }
    return null
  }

  if (originLocal && hop.pairedServer) {
    const executionHost = toRuntimeExecutionHostId(hop.pairedServer)
    return {
      hostId: origin.hostId,
      executionHost,
      client: serverRouteRpcClient(origin.client, executionHost)
    }
  }
  if (!originLocal) {
    const directOrigin = orderedDirect.find((entry) => entry.hostId === origin.hostId)
    if (directOrigin) {
      return { hostId: directOrigin.hostId, client: directOrigin.client }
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
  const withinDeadline = () => current() && Date.now() < deadline
  const first = await openMobileStructuredSession({ client, current: withinDeadline, source })
  if (first.kind === 'opened') {
    return { worktreeId: first.target.worktreeId, paneKey: chatPaneKey(first.target.sessionId) }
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
  if (!withinDeadline()) {
    return { failure: UNKNOWN_FAILURE }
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
    return 'failure' in terminal ? { ...terminal, resolvedHost } : { ...terminal, resolvedHost }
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
    return 'failure' in terminal ? { ...terminal, resolvedHost } : { ...terminal, resolvedHost }
  }
  return second.kind === 'failed'
    ? { failure: second.failure, resolvedHost }
    : { failure: UNKNOWN_FAILURE, resolvedHost }
}
