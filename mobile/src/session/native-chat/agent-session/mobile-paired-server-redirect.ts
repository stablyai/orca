import type {
  StructuredSessionOpenFailure,
  StructuredSessionOpenResult,
  StructuredSessionOpenSource
} from '../../../../../src/shared/agent-session/view/open-structured-agent-session'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { peerBoundRpcClient } from '../../../worktree/execution-hosts/peer-bound-rpc-client'
import { mapWithConcurrency } from '../../../../../src/shared/concurrency/map-with-concurrency'
import { chatPaneKey } from '../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { readWhileBotLinkConnected } from '../../../bots/bot-link-connection-read'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { connectionHostStatus } from '../../../query/host-status-query'
import { relayHostsFeed } from '../../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../../worktree/execution-hosts/server-route-rpc-client'
import { openMobileAgentMessageTerminal } from '../../tabs/mobile-agent-message-terminal'
import { openMobileStructuredSession } from './open-mobile-structured-session'
import { readMobileRedirectHostStatus } from './mobile-redirect-peer'

export type MobileResolvedSessionHost = {
  hostId: string
  executionHost?: ExecutionHostId
  expectedPeerFingerprint?: string
}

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
  | { kind: 'lookup'; peerFingerprint: string }
  | { kind: 'terminal'; handle: string; peerFingerprint?: string }

export type MobileSessionLocateOutcome =
  | { worktreeId: string; paneKey: string; resolvedHost?: MobileResolvedSessionHost }
  | { failure: StructuredSessionOpenFailure; resolvedHost?: MobileResolvedSessionHost }
  | { superseded: true }

const UNKNOWN_FAILURE: StructuredSessionOpenFailure = { reason: 'unknown', beforeEffects: true }

export function selectMobilePairedRedirect(
  result: StructuredSessionOpenResult
): MobilePairedRedirectHop | undefined {
  if (
    result.kind === 'failed' &&
    result.failure.reason === 'unknown' &&
    result.failure.pairedServerFingerprint
  ) {
    return {
      kind: 'lookup',
      peerFingerprint: result.failure.pairedServerFingerprint
    }
  }
  if (result.kind === 'terminal' && result.environmentId) {
    return {
      kind: 'terminal',
      handle: result.handle,
      peerFingerprint: result.peerFingerprint
    }
  }
  return undefined
}

export async function resolveMobilePairedRedirectTarget(
  origin: { client: RpcClient } & MobilePairedRedirectContext,
  hop: MobilePairedRedirectHop,
  options: { current: () => boolean; deadline: number }
): Promise<MobilePairedRedirectTarget | null> {
  const expectedPeer = hop.peerFingerprint
  if (!expectedPeer) {
    return null
  }
  const current = () => options.current() && Date.now() < options.deadline
  const direct = origin.getAllClients().filter((entry) => entry.client.getState() === 'connected')
  const originLocal = !origin.executionHost || origin.executionHost === LOCAL_EXECUTION_HOST_ID
  const cached = direct.find(
    (entry) =>
      !(entry.hostId === origin.hostId && originLocal) &&
      connectionHostStatus(entry.client)?.status.peerFingerprint === expectedPeer
  )
  if (cached && current()) {
    return { ...cached, generation: cached.client.getGeneration?.() }
  }
  return new Promise((resolve) => {
    let found: MobilePairedRedirectTarget | null = null
    const choose = (target: MobilePairedRedirectTarget) => {
      if (!found) {
        found = target
        resolve(target)
      }
    }
    const directWork = mapWithConcurrency(direct, 4, async (entry) => {
      if (found || !current() || (entry.hostId === origin.hostId && originLocal)) {
        return
      }
      const generation = entry.client.getGeneration?.()
      const fingerprint = (
        await readMobileRedirectHostStatus(entry.client, current, options.deadline)
      )?.peerFingerprint
      if (
        fingerprint === expectedPeer &&
        current() &&
        entry.client.getGeneration?.() === generation
      ) {
        choose({ ...entry, generation })
      }
    })
    const permits = new PrioritySemaphore(4)
    const relayProbes: Promise<unknown>[] = []
    const relayed = mapWithConcurrency(
      [...direct].sort(
        (a, b) => Number(b.hostId === origin.hostId) - Number(a.hostId === origin.hostId)
      ),
      4,
      async (entry) => {
        if (found || !current() || entry.client.carriesRpcEnvelope?.() === false) {
          return
        }
        const generation = entry.client.getGeneration?.()
        const sameConnection = () =>
          !found &&
          current() &&
          entry.client.getState() === 'connected' &&
          entry.client.getGeneration?.() === generation
        const hosts = await readWhileBotLinkConnected(
          entry.client,
          () => relayHostsFeed(entry.client).readAll(),
          {
            timeoutMs: Math.min(3_000, options.deadline - Date.now())
          }
        ).catch(() => null)
        if (
          !hosts?.length ||
          !sameConnection() ||
          !(
            await readMobileRedirectHostStatus(entry.client, sameConnection, options.deadline)
          )?.capabilities?.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY)
        ) {
          return
        }
        relayProbes.push(
          mapWithConcurrency(hosts, 4, async (host, index) => {
            if (!sameConnection()) {
              return
            }
            const release = await permits.acquire(index)
            try {
              if (
                !sameConnection() ||
                host.relay !== 'ready' ||
                (entry.hostId === origin.hostId && host.hostId === origin.executionHost)
              ) {
                return
              }
              const routed = serverRouteRpcClient(entry.client, host.hostId)
              const routedGeneration = routed.getGeneration?.()
              const fingerprint = (
                await readMobileRedirectHostStatus(routed, sameConnection, options.deadline)
              )?.peerFingerprint
              if (
                fingerprint === expectedPeer &&
                sameConnection() &&
                routed.getState() === 'connected' &&
                routed.getGeneration?.() === routedGeneration
              ) {
                choose({
                  hostId: entry.hostId,
                  executionHost: host.hostId,
                  expectedPeerFingerprint: expectedPeer,
                  client: peerBoundRpcClient(routed, expectedPeer),
                  generation: routedGeneration
                })
              }
            } finally {
              release()
            }
          }).catch(() => {})
        )
      }
    )
    void Promise.allSettled([directWork, relayed]).then(async () => {
      await Promise.allSettled(relayProbes)
      resolve(found)
    })
  })
}

export async function openMobileStructuredSessionWithRedirect(args: {
  client: RpcClient
  source: StructuredSessionOpenSource
  current: () => boolean
  deadline: number
  hostContext?: MobilePairedRedirectContext
}): Promise<MobileSessionLocateOutcome> {
  const { client, source, current, deadline, hostContext } = args
  const cancelled = (resolvedHost?: MobileResolvedSessionHost): MobileSessionLocateOutcome =>
    current()
      ? { failure: { reason: 'unreachable', beforeEffects: false }, resolvedHost }
      : { superseded: true }
  const withinDeadline = () => current() && Date.now() < deadline
  const generation = client.getGeneration?.()
  const originCurrent = () =>
    withinDeadline() && client.getState() === 'connected' && client.getGeneration?.() === generation
  const first = await openMobileStructuredSession({
    client,
    source,
    current: originCurrent,
    deadline
  })
  if (!originCurrent() || first.kind === 'superseded') {
    return cancelled()
  }
  if (first.kind === 'opened') {
    return {
      worktreeId: first.target.worktreeId,
      paneKey: chatPaneKey(first.target.sessionId)
    }
  }
  const hop = selectMobilePairedRedirect(first)
  if (!hop || !hostContext) {
    if (first.kind === 'terminal' && !hop) {
      return await openMobileAgentMessageTerminal(client, first.handle, withinDeadline, deadline)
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
    executionHost: target.executionHost,
    expectedPeerFingerprint: target.expectedPeerFingerprint
  }
  const targetCurrent = () =>
    originCurrent() &&
    target.client.getState() === 'connected' &&
    target.client.getGeneration?.() === target.generation
  if (hop.kind === 'terminal') {
    const terminal = await openMobileAgentMessageTerminal(
      target.client,
      hop.handle,
      targetCurrent,
      deadline
    )
    return targetCurrent() ? { ...terminal, resolvedHost } : cancelled(resolvedHost)
  }

  const second = await openMobileStructuredSession({
    client: target.client,
    current: targetCurrent,
    deadline,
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
