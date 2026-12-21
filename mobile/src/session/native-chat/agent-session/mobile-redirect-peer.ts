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
