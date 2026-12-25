// Desktop-to-Lark message mirroring transport for Bot chats linked to a Feishu / Lark thread.
import { createHash } from 'node:crypto'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationMirrorTransport } from '../external-conversations/conversation-mirror-transport'
import { slackMirrorContent } from '../external-conversations/slack-mirror-cloud'
import { buildAnswerCard } from './lark-cards'
import { deliverLarkMessage, resolveLarkDeliveryTarget } from './lark-bridge-delivery'
import type { LarkBridge } from './lark-bridge'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'

export type LarkMirrorHost = {
  stateStore: LarkStateStore
  wsManager: Pick<LarkWsManager, 'getConnectionState'>
  bridge: Pick<LarkBridge, 'replyInThreadDisabled'>
  getRestClient(appId: string): LarkRestClient | null
  getBotNameForApp?(appId: string): string
}

function resolveConnectedLarkTarget(host: LarkMirrorHost, link: ExternalConversationLink) {
  if (link.source !== 'lark' || link.bot?.kind !== 'bot') {
    return null
  }
  const parsed = parseLarkConversationExternalId(link.externalId)
  if (!parsed) {
    return null
  }
  const client = host.getRestClient(parsed.appId)
  if (!client || host.wsManager.getConnectionState(parsed.appId) !== 'connected') {
    return null
  }
  const target = resolveLarkDeliveryTarget(
    host.stateStore,
    (appId) => host.getBotNameForApp?.(appId) ?? 'Orca',
    parsed.appId,
    link.externalId
  )
  return target ? { client, target, appId: parsed.appId } : null
}

export function createLarkConversationMirror(host: LarkMirrorHost): ConversationMirrorTransport {
  return {
    available: (link) => resolveConnectedLarkTarget(host, link) !== null,
    defaultOn: () => false,
    status: async (link) =>
      resolveConnectedLarkTarget(host, link) !== null ? { customize: true } : null,
    post: async (link, clientMessageId, body, signal) => {
      if (signal.aborted) {
        return { ok: false, error: 'aborted' }
      }
      const resolved = resolveConnectedLarkTarget(host, link)
      if (!resolved) {
        return { ok: false, error: 'thread_unavailable' }
      }
      const content = await slackMirrorContent(body)
      const account = body.typedBy?.by === 'device' ? body.typedBy.account?.trim() : undefined
      const attribution =
        body.typedBy?.by === 'agent' ? '' : account ? `From ${account} in Orca` : 'From Orca'
      const text = [attribution, content.text].filter(Boolean).join('\n')
      if (!text) {
        return { ok: true }
      }
      const card = await buildAnswerCard({ markdown: text, plain: text })
      const uuid = createHash('sha256')
        .update(`lark-mirror:${resolved.appId}:${link.externalId}:${clientMessageId}`)
        .digest('hex')
        .slice(0, 48)
      await deliverLarkMessage(resolved.client, resolved.target, 'interactive', card, {
        replyInThreadDisabled: host.bridge.replyInThreadDisabled,
        uuid
      })
      return { ok: true }
    }
  }
}
