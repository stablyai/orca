// Bridges an admitted WeCom message into Orca's external conversation seam and owns the reply window.
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import type { WeComMedia } from './wecom-media'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import {
  openWeComReplyWindow,
  sendWeComAnswer,
  weComStreamId,
  WECOM_PLACEHOLDER_WAIT_MS,
  withinPlaceholderBudget,
  type WeComPost,
  type WeComReplySender
} from './wecom-bridge-delivery'
import { WeComReplyDrainer, type WeComReplyDrainerDeps } from './wecom-reply-drainer'
import type { WeComRoutedMessage } from './wecom-router'
import type { WeComStateStore } from './wecom-state-store'

/** A turn that never lands still owes the asker a line; this is what they read instead of silence. */
const START_FAILED_NOTICE = 'Orca could not start a chat for this message. Try again in a moment.'

export type WeComBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WeComStateStore
  media?: WeComMedia
  active?: (routed: WeComRoutedMessage) => boolean
  authorizeReply?: WeComReplyDrainerDeps['authorizeReply']
  post?: WeComPost
  send: WeComReplySender
  listBotIds: () => string[]
  replyJournal: () => ConnectorReplyJournal | null
  now?: () => number
  outboxRetryBaseMs?: number
  /** How long a reply waits for the placeholder's receipt before choosing another way. */
  placeholderWaitMs?: number
}

export class WeComBridge {
  private readonly deps: WeComBridgeDeps
  private readonly now: () => number
  private readonly placeholderWaitMs: number
  private readonly drainer: WeComReplyDrainer
  /** The live receipts of placeholders this process sent, one read each. */
  private readonly openings = new Map<string, Promise<boolean>>()

  constructor(deps: WeComBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.placeholderWaitMs = deps.placeholderWaitMs ?? WECOM_PLACEHOLDER_WAIT_MS
    this.drainer = new WeComReplyDrainer({
      stateStore: deps.stateStore,
      replyJournal: deps.replyJournal,
      send: deps.send,
      post: deps.post,
      authorizeReply: deps.authorizeReply,
      listBotIds: deps.listBotIds,
      placeholderOutcome: (externalId, deliveryId) =>
        this.placeholderReceipt(externalId, deliveryId),
      forgetPlaceholder: (externalId, deliveryId) => this.forgetPlaceholder(externalId, deliveryId),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.outboxRetryBaseMs !== undefined ? { retryBaseMs: deps.outboxRetryBaseMs } : {})
    })
  }

  stop(): void {
    this.openings.clear()
    this.drainer.stop()
  }

  /** Drops the receipt of one message whose answer will never be read from it. */
  forgetPlaceholder(externalId: string, deliveryId: string): void {
    this.openings.delete(`${externalId}\0${deliveryId}`)
  }

  /** Receipts still held, one per message whose answer has not been delivered yet. */
  pendingReceiptCount(): number {
    return this.openings.size
  }

  clearBot(wecomBotId: string): void {
    // Openings are keyed by conversation, whose id starts with the bot's: match on that, not on the key's head.
    const prefix = `${wecomBotId}:`
    for (const key of this.openings.keys()) {
      if (key.startsWith(prefix)) {
        this.openings.delete(key)
      }
    }
    this.drainer.clearBot(wecomBotId)
  }

  /**
   * The platform's receipt for this callback's placeholder: read once, waiting at most the host's
   * budget. Undefined means it has not said anything yet, so the answer takes another route.
   */
  private async placeholderReceipt(
    externalId: string,
    deliveryId: string
  ): Promise<boolean | undefined> {
    const key = `${externalId}\0${deliveryId}`
    const opening = this.openings.get(key)
    if (!opening) {
      return undefined
    }
    this.openings.delete(key)
    const receipt = await withinPlaceholderBudget(opening, this.placeholderWaitMs)
    if (receipt !== undefined) {
      // The persisted binding remembers it too, so a restart can still finish the stream.
      this.deps.stateStore.updateReplyBinding(externalId, deliveryId, {
        placeholderAccepted: receipt
      })
    }
    return receipt
  }

  drainReplies(onlyWeComBotId?: string): Promise<void> {
    return this.drainer.drain(onlyWeComBotId)
  }

  async dispatchInbound(routed: WeComRoutedMessage): Promise<boolean> {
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
    this.openings.set(
      `${externalId}\0${routed.msgid}`,
      opening.then((opened) => opened.accepted)
    )
    this.deps.stateStore.rememberReplyBinding({
      wecomBotId,
      externalId,
      senderUserId: routed.senderUserId,
      installationId: credential.installationId,
      deliveryId: routed.msgid,
      reqId: routed.reqId,
      streamId,
      streamStartedAt: now,
      createdAt: now
    })
    void opening
      .then((opened) => {
        if (
          this.deps.stateStore.getReplyBinding(externalId, routed.msgid)?.reqId === routed.reqId
        ) {
          this.deps.stateStore.updateReplyBinding(externalId, routed.msgid, {
            placeholderAccepted: opened.accepted
          })
        }
      })
      .catch(() => undefined)

    const key: ConversationKey = { source: 'wecom', externalId }
    const text = (await this.deps.media?.prepare(routed.body, routed.text)) ?? routed.text
    if (this.deps.active && !this.deps.active(routed)) {
      this.forgetPlaceholder(externalId, routed.msgid)
      this.deps.stateStore.forgetReplyBinding(externalId, routed.msgid)
      throw new Error('wecom_delivery_interrupted')
    }
    const asker = {
      name: routed.senderName,
      userId: routed.senderUserId,
      role: routed.role,
      text,
      context: [],
      place: {
        kind: routed.isGroup ? ('channel' as const) : ('direct_message' as const),
        id: routed.conversationId
      }
    }
    const reply = { account: weComReplyAccount(wecomBotId) }
    const target = { kind: 'bot' as const, botId: routed.bot.id }
    const host = this.deps.host()
    try {
      const delivered = await deliverLocalMessage(seam, host, key, routed.msgid, {
        agent: routed.bot.agent,
        target,
        prompt: text,
        asker,
        reply
      })
      if (delivered.outcome === 'refused') {
        throw new Error('wecom_delivery_refused')
      }
      return delivered.outcome === 'accepted'
    } catch (error: unknown) {
      this.deps.stateStore.forgetReplyBinding(externalId, routed.msgid)
      console.warn('[wecom] could not start a turn; telling the asker', {
        wecomBotId,
        reason: error instanceof Error ? error.message : 'unknown'
      })
      // The placeholder is already out; whether the platform took it decides how the notice lands.
      const accepted =
        (await this.placeholderReceipt(externalId, routed.msgid).catch(() => undefined)) === true
      await sendWeComAnswer(this.deps.send, {
        wecomBotId,
        reqId: routed.reqId,
        text: START_FAILED_NOTICE,
        stream: { id: streamId, startedAt: now, accepted },
        now: this.now()
      })
      return false
    }
  }
}
