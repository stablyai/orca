import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  connectionHostStatus,
  decodeHostStatusReply,
  sendHostStatusRead
} from '../../../query/host-status-query'
import { readWhileBotLinkConnected } from '../../../bots/bot-link-connection-read'
import type { HostStatusReply } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { peerBoundRpcClient } from '../../../worktree/execution-hosts/peer-bound-rpc-client'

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
      () =>
        sendHostStatusRead(client, {
          timeoutMs,
          failWhenDisconnected: true,
          envelope: { idlePassive: true }
        }),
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
  routed: RpcClient,
  expectedPeer: string,
  current: () => boolean,
  deadline: number
): Promise<RpcClient | null> {
  const peer = (await readMobileRedirectHostStatus(routed, current, deadline))?.peerFingerprint
  if (!peer || peer !== expectedPeer || !current() || Date.now() >= deadline) {
    return null
  }
  return peerBoundRpcClient(routed, peer)
}
