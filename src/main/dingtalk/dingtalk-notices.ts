// Short notices back to a DingTalk sender (not authorized, unsupported content, pairing confirmations).
import type { DingTalkAppCredential } from './dingtalk-credential-store'
import type { DingTalkInboundMessage } from './dingtalk-message-text'
import type { DingTalkRestClient } from './dingtalk-rest-client'

/** Immediate notices ride the message's session webhook while it lives; else the proactive API. */
export async function sendDingTalkNotice(
  client: DingTalkRestClient | undefined,
  message: DingTalkInboundMessage,
  text: string,
  now: number
): Promise<void> {
  if (!client) {
    return
  }
  const webhookLive =
    message.sessionWebhook &&
    (message.sessionWebhookExpiresAt === undefined ||
      message.sessionWebhookExpiresAt - 60_000 > now)
  try {
    if (webhookLive && message.sessionWebhook) {
      await client.replyWebhook(message.sessionWebhook, text)
    } else if (message.conversationType === 'group') {
      await client.sendText({ kind: 'group', openConversationId: message.openConversationId }, text)
    } else if (message.senderStaffId) {
      await client.sendText({ kind: 'dm', staffId: message.senderStaffId }, text)
    }
  } catch {
    // A notice that cannot be posted is dropped.
  }
}

type PairingHost = {
  updateAppMetadata: (
    clientId: string,
    patch: Partial<Omit<DingTalkAppCredential, 'clientId' | 'clientSecret' | 'installationId'>>,
    expected?: (existing: DingTalkAppCredential) => boolean
  ) => Promise<DingTalkAppCredential | null>
  router: { clearPairingCode: (clientId: string) => void }
  notice: (
    app: DingTalkAppCredential,
    message: DingTalkInboundMessage,
    text: string
  ) => Promise<void>
}

/** Binds the sender of a valid pairing code as the robot's owner, once. */
export async function completeDingTalkOwnerPairing(
  host: PairingHost,
  app: DingTalkAppCredential,
  message: DingTalkInboundMessage,
  onOwnerPaired?: (
    botId: string,
    clientId: string,
    ownerStaffId: string,
    ownerName?: string
  ) => Promise<void>
): Promise<void> {
  const staffId = message.senderStaffId
  if (!staffId) {
    return
  }
  const ownerName = message.senderNick || undefined
  const updated = await host.updateAppMetadata(
    app.clientId,
    { ownerStaffId: staffId, ...(ownerName ? { ownerName } : {}) },
    // Skip when the robot was replaced, re-keyed or already paired while this message was in flight.
    (existing) =>
      existing.installationId === app.installationId &&
      existing.botId === app.botId &&
      existing.clientSecret === app.clientSecret &&
      !existing.ownerStaffId
  )
  if (!updated) {
    return
  }
  host.router.clearPairingCode(app.clientId)
  await onOwnerPaired?.(app.botId, app.clientId, staffId, ownerName)
  await host.notice(updated, message, 'Owner linked. You can message me here anytime.')
}
