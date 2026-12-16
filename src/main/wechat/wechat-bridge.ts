// Bridges WechatRouter events to ExternalConversationSeam and delegates reply outbox draining.
// v1 is owner DM only: no status cards, no threads, no prompt cards.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { wechatConversationExternalId, wechatReplyAccount } from './wechat-addressing'
import type { WechatRoutedMessage } from './wechat-router'
import { WechatReplyDrainer } from './wechat-reply-drainer'
import type { WechatApiClient } from './wechat-api-client'
import type { WechatStateStore } from './wechat-state-store'

/** The immediate "got it" sent once a message is admitted; exported so the receipt test can
 *  assert on it without repeating the copy. */
export const WECHAT_INBOUND_RECEIPT_TEXT = 'Got it — looking into your message now.'

export type WechatBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: WechatStateStore
  getClient: (wechatBotId: string) => WechatApiClient | null
  listConnectedBotIds: () => string[]
  getRouter: () => WechatRouterLike
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  outboxRetryBaseMs?: number
}

/** The bridge only needs the router's shape; kept loose so tests can stub it. */
type WechatRouterLike = {
  handleMessage: (
    app: WechatRoutedMessage['app'],
    message: WechatRoutedMessage['message']
  ) => Promise<void>
}

export class WechatBridge {
  private readonly deps: WechatBridgeDeps
  private readonly drainer: WechatReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: WechatBridgeDeps) {
    this.deps = deps
    this.drainer = new WechatReplyDrainer({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      listConnectedBotIds: deps.listConnectedBotIds,
      replyJournal: deps.replyJournal,
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      // v1 delivers through the outbox; turn-end events need no direct handling yet.
      if (event.kind === 'turn-ended') {
        void this.drainer.drain()
      }
    })
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.drainer.stop()
  }

  clearBot(wechatBotId: string): void {
    this.drainer.clearBot(wechatBotId)
  }

  drainReplies(onlyWechatBotId?: string): Promise<void> {
    return this.drainer.drain(onlyWechatBotId)
  }

  /** Wakes the outbox drainer after the shared journal fills WeChat reply rows. */
  repliesFilled(): void {
    void this.drainer.drain()
  }

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  async dispatchInbound(routed: WechatRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    if (!seam) {
      return
    }
    this.startWatching()
    const { app, bot, message, role } = routed
    const externalId = wechatConversationExternalId(app.wechatBotId, message.fromUserId)
    const key = { source: 'wechat' as const, externalId }
    const asker: ConnectorAsker = {
      userId: message.fromUserId,
      ...(routed.app.ownerName && role === 'owner' ? { name: routed.app.ownerName } : {}),
      role,
      text: message.text,
      place: { kind: 'direct_message', id: message.fromUserId },
      context: []
    }
    const reply = { account: wechatReplyAccount(app.wechatBotId) }
    const host = this.deps.host()
    const delivery = await deliverLocalMessage(seam, host, key, message.messageId, {
      agent: bot.agent,
      target: { kind: 'bot-chat', botId: bot.id },
      prompt: message.text,
      asker,
      reply
    })
    this.sendReceipt(app.wechatBotId, message.fromUserId, message.contextToken, delivery)
    if (delivery.outcome === 'refused') {
      console.warn('[wechat] conversation start refused', {
        wechatBotId: app.wechatBotId,
        reason: delivery.reason
      })
    }
  }

  /** An immediate "got it" for the owner: the turn that answers can run long, and silence reads as
   *  a dead bot. Best-effort: a receipt that fails never blocks or repeats the answer. */
  private sendReceipt(
    wechatBotId: string,
    fromUserId: string,
    contextToken: string | undefined,
    delivery: { outcome: string }
  ): void {
    if (delivery.outcome === 'refused') {
      return
    }
    const client = this.deps.getClient(wechatBotId)
    if (!client) {
      return
    }
    void client
      .sendMessage(fromUserId, WECHAT_INBOUND_RECEIPT_TEXT, contextToken)
      .catch((error: unknown) => {
        console.warn('[wechat] receipt send failed', { wechatBotId, error })
      })
  }
}
