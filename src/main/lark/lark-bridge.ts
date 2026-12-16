// Bridges LarkRouter events to ExternalConversationSeam and delegates reply outbox draining.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { rewatchLocal } from '../external-conversations/external-conversation-watch-audiences'
import { hasLarkMessageAttachments, prepareLarkInboundMessage } from './lark-attachments'
import {
  buildConnectorAsker,
  notifyLarkDispatchFailed,
  openLarkGroupThread
} from './lark-bridge-delivery'
import { answerLarkPrompt, handleLarkPromptSeamEvent } from './lark-prompt-delivery'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import type { OutboundFileItem } from '../local-connectors/outbound-files'
import { sendLarkFiles } from './lark-outbound-files'
import { LarkReplyDrainer, larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import {
  bindStatusCardDrainerCallbacks,
  createLarkTurnUi,
  openLarkTurn,
  releaseLarkTurn,
  toActiveLarkTurnUi,
  type LarkTurnUi
} from './lark-status-cards'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000
const ACK_REACTION_EMOJI = 'OnIt'

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  resolveActorName?: (appId: string, openId: string) => string
  getRouter: () => LarkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
}

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly turnUi: LarkTurnUi
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly ackReactions: ConnectorAckReactions<string>
  private readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.turnUi = createLarkTurnUi({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      replyInThreadDisabled: this.replyInThreadDisabled,
      now: this.now,
      patchThrottleMs: deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    })
    this.ackReactions = new ConnectorAckReactions<string>(async (appId, messageId, reactionId) => {
      await deps.getClient(appId)?.deleteReaction(messageId, reactionId)
    }, '[lark-bridge]')
    this.drainer = new LarkReplyDrainer({
      ...deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      ...bindStatusCardDrainerCallbacks(this.turnUi, deps.stateStore),
      clearAckReactions: (appId, messageIds) => this.ackReactions.clear(appId, messageIds),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  /** `replay`: an app just connected, so watch afresh (before releasing the old watch): its new
   *  snapshot replays prompts pending for that app, which had no client before. */
  startWatching(replay = false): void {
    const seam = this.unwatch && !replay ? null : this.deps.seam()
    if (seam) {
      this.unwatch = rewatchLocal(seam, this.deps.host(), this.unwatch, (event) => {
        void this.handleSeamEvent(event).catch((err: unknown) =>
          console.warn('[lark-bridge] seam event error', err)
        )
      })
    }
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.turnUi.clearAccount()
    this.ackReactions.forget()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    this.turnUi.clearAccount(appId)
    const prefix = `${appId}:`
    for (const key of this.replyInThreadDisabled) {
      if (key.startsWith(prefix)) {
        this.replyInThreadDisabled.delete(key)
      }
    }
    this.ackReactions.forget(appId)
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  sendFiles = (externalId: string, replyId: string, files: readonly OutboundFileItem[]) =>
    sendLarkFiles({
      ...this.deps,
      replyInThreadDisabled: this.replyInThreadDisabled,
      drainReplies: (id) => this.drainReplies(id),
      externalId,
      replyId,
      files
    })

  /** The message is already marked seen, so a redelivery is ignored: a failure is said, not silent. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    return this.dispatch(routed).catch(async (error: unknown) => {
      await notifyLarkDispatchFailed(this.deps.getClient(routed.app.appId), routed.event.messageId)
      await this.ackReactions.clear(routed.app.appId, [routed.event.messageId])
      throw error
    })
  }

  private async dispatch(routed: LarkRoutedMessage): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.app.appId)
    if (!seam || !client) {
      return
    }
    let text = routed.text
    let images: string[] = []
    if (hasLarkMessageAttachments(routed.event.msgType, routed.event.content)) {
      const prepared = await prepareLarkInboundMessage({
        client,
        event: routed.event,
        text,
        agent: routed.bot.agent,
        ensureChat: () => this.deps.host().chat?.ensure()
      })
      if (!prepared.text) {
        return
      }
      ;({ text, images } = prepared)
    }
    this.startWatching()
    const ack = client
      .addReaction(routed.event.messageId, ACK_REACTION_EMOJI)
      .then((r) => r.reactionId || null)
    this.ackReactions.track(routed.app.appId, routed.event.messageId, ack)

    let containerId = routed.event.chatId
    let statusMessageId: string | undefined
    let replyToMessageId: string | undefined = routed.event.messageId
    if (routed.isGroup && routed.existingThreadId) {
      containerId = routed.existingThreadId
      replyToMessageId = routed.existingRootMessageId ?? routed.event.messageId
    } else if (routed.isGroup) {
      const opened = await openLarkGroupThread(client, routed, this.replyInThreadDisabled)
      containerId = opened.threadId
      statusMessageId = opened.statusMessageId
      this.deps.stateStore.upsertThread({
        appId: routed.app.appId,
        threadId: opened.threadId,
        rootMessageId: routed.event.messageId,
        chatId: routed.event.chatId,
        botId: routed.bot.id,
        now: this.now()
      })
    }

    const externalId = larkConversationExternalId(routed.app.appId, containerId)
    this.ackReactions.setConversation(routed.app.appId, routed.event.messageId, externalId)
    const turn = await openLarkTurn(this.turnUi, this.deps.stateStore, client, {
      accountId: routed.app.appId,
      externalId,
      deliveryId: routed.event.messageId,
      existingStatusRef: statusMessageId,
      meta: {
        appId: routed.app.appId,
        botName: routed.bot.name,
        chatId: routed.event.chatId,
        replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
        isGroup: routed.isGroup,
        inboundMessageId: routed.event.messageId
      }
    })

    let delivery
    try {
      delivery = await deliverLocalMessage(
        seam,
        this.deps.host(),
        { source: 'lark', externalId },
        routed.event.messageId,
        {
          agent: routed.bot.agent,
          target: { kind: 'bot', botId: routed.bot.id },
          prompt: text,
          asker: buildConnectorAsker({ ...routed, text }),
          reply: { account: larkReplyAccount(routed.app.appId) },
          ...(images.length > 0 ? { images } : {})
        }
      )
    } catch (error) {
      await releaseLarkTurn(this.turnUi, externalId, turn, false)
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      const accepted = delivery.outcome === 'accepted'
      await releaseLarkTurn(this.turnUi, externalId, turn, accepted)
      if (!accepted) {
        await this.ackReactions.clear(routed.app.appId, [routed.event.messageId])
      }
    }
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkPrompt({
      seam: this.deps.seam(),
      host: this.deps.host,
      client: this.deps.getClient(prompt.appId),
      router: this.deps.getRouter(),
      resolveActorName: this.deps.resolveActorName,
      prompt,
      optionId,
      actorOpenId
    })
  }

  async cancelConversation(
    appId: string,
    externalId: string,
    openMessageId?: string
  ): Promise<boolean> {
    const seam = this.deps.seam()
    const parsed = parseLarkConversationExternalId(externalId)
    if (!seam || !parsed || parsed.appId !== appId) {
      return false
    }
    // Resolve a provisional rootMessageId card click to its canonical threadId conversation.
    const thread = this.deps.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
    const canonicalExternalId = thread
      ? larkConversationExternalId(appId, thread.threadId)
      : externalId
    const target = this.turnUi.resolveStopByStatus(appId, canonicalExternalId, openMessageId)
    if (!target) {
      return false
    }
    const delivery = await seam.cancel(
      this.deps.host(),
      { source: 'lark', externalId: canonicalExternalId },
      `stop_${appId}_${this.now()}`,
      target.turnId
    )
    return delivery.outcome === 'accepted'
  }

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
      return
    }
    const { externalId } = event.conversation
    const parsed = parseLarkConversationExternalId(externalId)
    if (!parsed) {
      return
    }
    if (event.kind === 'turn-started') {
      this.turnUi.bindTurnId(externalId, event.at, event.deliveryId)
    }
    const client = this.deps.getClient(parsed.appId)
    if (
      client &&
      (await handleLarkPromptSeamEvent({
        client,
        router: this.deps.getRouter(),
        stateStore: this.deps.stateStore,
        getBotNameForApp: this.deps.getBotNameForApp,
        replyInThreadDisabled: this.replyInThreadDisabled,
        appId: parsed.appId,
        activeTarget: this.turnUi.turns.get(externalId)?.[0]?.meta,
        event
      }))
    ) {
      return
    }
    if (event.kind === 'unlinked') {
      await this.ackReactions.clearConversation(parsed.appId, externalId)
      return
    }
    if (event.kind === 'activity') {
      await this.turnUi.handleActivity(externalId, event.text ?? 'Working…', event.turnId, true)
      return
    }
    if (event.kind !== 'turn-ended') {
      return
    }
    const ended = this.turnUi.shiftTurn(externalId)
    await this.drainer.handleTurnEnded(
      parsed.appId,
      event,
      ended ? toActiveLarkTurnUi(ended) : undefined,
      this.now()
    )
  }
}
