// Desktop-to-Lark message mirroring transport for Bot chats linked to a Feishu / Lark thread.
import { createHash } from 'node:crypto'
import { isLarkOwnerDmMirrorLink } from '../../shared/connectors/conversation-mirror-presentation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationMirrorTransport } from '../external-conversations/conversation-mirror-transport'
import { slackMirrorContent } from '../external-conversations/slack-mirror-cloud'
import { deliverLarkAnswer } from './lark-answer-delivery'
import { resolveLarkDeliveryTarget } from './lark-bridge-delivery'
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
  if (!isLarkOwnerDmMirrorLink(link)) {
    return null
  }
  const parsed = parseLarkConversationExternalId(link.externalId)
  if (!parsed) {
    return null
  }
  const thread = host.stateStore.findThread(parsed.appId, { threadId: parsed.containerId })
  if (!thread || !thread.direct || (thread.botId && thread.botId !== link.bot?.botId)) {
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
  return target && !target.isGroup ? { client, target, appId: parsed.appId } : null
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
      if (signal.aborted) {
        return { ok: false, error: 'aborted' }
      }
      if (content.paths.length > 0) {
        return { ok: false, error: 'unsupported_attachment' }
      }
      if (!content.text) {
        return { ok: false, error: 'empty' }
      }
      const account = body.typedBy?.by === 'device' ? body.typedBy.account?.trim() : undefined
      const attribution =
        body.typedBy?.by === 'agent' ? '' : account ? `From ${account} in Orca` : 'From Orca'
      const text = [attribution, content.text].filter(Boolean).join('\n')
      // Bound to 40 chars so deliverLarkAnswer's `:card` / `:file` suffix stays within Lark's 50-char uuid cap.
      const uuid = createHash('sha256')
        .update(`lark-mirror:${resolved.appId}:${link.externalId}:${clientMessageId}`)
        .digest('hex')
        .slice(0, 40)
      let refused = false
      await deliverLarkAnswer(
        resolved.client,
        resolved.target,
        { markdown: text, message: text, plain: text, file: text },
        {
          replyInThreadDisabled: host.bridge.replyInThreadDisabled,
          uuid,
          onRefused: () => {
            refused = true
          }
        }
      )
      return refused ? { ok: false, error: 'content_refused' } : { ok: true }
    }
  }
}
