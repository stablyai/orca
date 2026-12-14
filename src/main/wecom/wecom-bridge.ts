// Bridges an admitted WeCom message into Orca's external conversation seam and owns the reply window.
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import {
  openWeComReplyWindow,
  sendWeComAnswer,
  weComStreamId,
  type WeComReplySender
} from './wecom-bridge-delivery'
import { WeComReplyDrainer } from './wecom-reply-drainer'
import type { WeComRoutedMessage } from './wecom-router'
import type { WeComStateStore } from './wecom-state-store'

/** A turn that never lands still owes the asker a line; this is what they read instead of silence. */
const START_FAILED_NOTICE = 'Orca could not start a chat for this message. Try again in a moment.'

export type WeComBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WeComStateStore
  send: WeComReplySender
  listBotIds: () => string[]
  replyJournal: () => ConnectorReplyJournal | null
  now?: () => number
  outboxRetryBaseMs?: number
}

export class WeComBridge {
  private readonly deps: WeComBridgeDeps
  private readonly now: () => number
  private readonly drainer: WeComReplyDrainer

  constructor(deps: WeComBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.drainer = new WeComReplyDrainer({
      stateStore: deps.stateStore,
      replyJournal: deps.replyJournal,
      send: deps.send,
      listBotIds: deps.listBotIds,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.outboxRetryBaseMs !== undefined ? { retryBaseMs: deps.outboxRetryBaseMs } : {})
    })
  }

  stop(): void {
    this.drainer.stop()
  }

  clearBot(wecomBotId: string): void {
    this.drainer.clearBot(wecomBotId)
  }

  drainReplies(onlyWeComBotId?: string): Promise<void> {
    return this.drainer.drain(onlyWeComBotId)
  }

  async dispatchInbound(routed: WeComRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    if (!seam) {
      // Nothing can answer here: throwing keeps the callback unseen, so a re-push retries later.
      throw new Error('wecom_conversations_unavailable')
    }
    const { credential } = routed
    const wecomBotId = credential.wecomBotId
    const externalId = routed.externalId
    const now = this.now()
    // The platform wants an answer inside five seconds, so the stream opens before any agent work. Its
    // ack is not waited on: the frame is out, and the answer queues behind it on the same req_id.
    const opening = openWeComReplyWindow(this.deps.send, {
      wecomBotId,
      reqId: routed.reqId,
      deliveryId: routed.msgid,
      now
    })
    const streamId = weComStreamId(routed.msgid)
    this.deps.stateStore.rememberReplyBinding({
      wecomBotId,
      externalId,
      deliveryId: routed.msgid,
      reqId: routed.reqId,
      streamId,
      streamStartedAt: now,
      createdAt: now
    })
    void opening
      .then((opened) => {
        this.deps.stateStore.updateReplyBinding(externalId, routed.msgid, {
          placeholderAccepted: opened.accepted
        })
      })
      .catch(() => undefined)

    const key: ConversationKey = { source: 'wecom', externalId }
    const asker = {
      userId: routed.senderUserId,
      role: routed.role,
      text: routed.text,
      context: [],
      place: {
        kind: routed.isGroup ? ('channel' as const) : ('direct_message' as const),
        id: routed.conversationId
      }
    }
    const reply = { account: weComReplyAccount(wecomBotId) }
    const target = { kind: 'bot-chat' as const, botId: routed.bot.id }
    const host = this.deps.host()
    try {
      await (seam.linkedChat(key, routed.bot.id)
        ? seam.send(host, key, routed.msgid, { text: routed.text, asker, reply })
        : seam.start(host, key, routed.msgid, {
            agent: routed.bot.agent,
            target,
            prompt: routed.text,
            asker,
            reply
          }))
    } catch (error: unknown) {
      this.deps.stateStore.forgetReplyBinding(externalId, routed.msgid)
      console.warn('[wecom] could not start a turn; telling the asker', {
        wecomBotId,
        reason: error instanceof Error ? error.message : 'unknown'
      })
      // The stream is already out; its placeholder is what the asker saw, so the notice replaces it.
      await sendWeComAnswer(this.deps.send, {
        wecomBotId,
        reqId: routed.reqId,
        text: START_FAILED_NOTICE,
        stream: { id: streamId, startedAt: now, accepted: true },
        now: this.now()
      }).catch(() => undefined)
    }
  }
}
