import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  sendHostStatusRead
} from '../../../query/host-status-query'
import { readWhileBotLinkConnected } from '../../../bots/bot-link-connection-read'
import type { HostStatusReply } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

export async function readMobileRedirectHostStatus(
  client: RpcClient,
  current: () => boolean,
  deadline: number
): Promise<HostStatusReply | undefined> {
  if (!current() || client.getState() !== 'connected' || Date.now() >= deadline) {
    return undefined
  }
  const cached = connectionHostStatus(client)?.status
  if (cached?.peerFingerprint) {
    return cached
  }
  const generation = client.getGeneration?.()
  try {
    const timeoutMs = Math.min(3_000, deadline - Date.now())
    const reply = await readWhileBotLinkConnected(
      client,
      () => sendHostStatusRead(client, { timeoutMs, failWhenDisconnected: true }),
      { timeoutMs }
    )
    return current() && client.getGeneration?.() === generation
      ? (decodeHostStatusReply(reply)?.status ?? undefined)
      : undefined
  } catch {
    return undefined
  }
}

export async function supportsMobileRedirectRelay(
  desktop: RpcClient,
  current: () => boolean,
  deadline: number
): Promise<boolean> {
  if (desktop.carriesRpcEnvelope?.() === false) {
    return false
  }
  const desktopStatus = await readMobileRedirectHostStatus(desktop, current, deadline)
  return (
    desktopStatus?.capabilities?.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY) === true
  )
}

export async function bindMobileRedirectRelay(
  desktop: RpcClient,
  routed: RpcClient,
  expectedPeer: string | undefined,
  current: () => boolean,
  deadline: number
): Promise<RpcClient | null> {
  const peer = (await readMobileRedirectHostStatus(routed, current, deadline))?.peerFingerprint
  if (!peer || (expectedPeer && peer !== expectedPeer) || !current() || Date.now() >= deadline) {
    return null
  }
  const bound: RpcClient = {
    ...routed,
    requestRoute: () => ({ client: bound, intermediary: desktop }),
    sendRequest: (method, params, options) =>
      routed.sendRequest(method, params, {
        ...options,
        envelope: { ...options?.envelope, expectedPeerFingerprint: peer }
      }),
    subscribe: (method, params, onData, options) =>
      routed.subscribe(method, params, onData, {
        ...options,
        envelope: { ...options?.envelope, expectedPeerFingerprint: peer }
      })
  }
  return bound
}
