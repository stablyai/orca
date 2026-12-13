// Bridges DingTalkRouter to ExternalConversationSeam: emotion ack, AI status card, text prompts, Stop.
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { DINGTALK_EMOTION_THINKING, sendDingTalkEmotion } from './dingtalk-card-api'
import type { DingTalkAppCredential } from './dingtalk-credential-store'
import { dingtalkReplyAccount, parseDingTalkConversationExternalId } from './dingtalk-message-text'
import { DingTalkReplyDrainer } from './dingtalk-reply-drainer'
import type { DingTalkRestClient, DingTalkTarget } from './dingtalk-rest-client'
import type {
  DingTalkPendingPrompt,
  DingTalkRoutedMessage,
  DingTalkRouter
} from './dingtalk-router'
import type { DingTalkStateStore } from './dingtalk-state-store'
import { DingTalkCards } from './dingtalk-status-cards'
import { buildDingTalkAsker, dingtalkPromptText, routedTarget } from './dingtalk-routed-message'

export { dingtalkPromptText } from './dingtalk-routed-message'

const PROGRESS_THROTTLE_MS = 3_000

type ActiveTurn = {
  clientId: string
  deliveryIds: string[]
  outTrackId?: string
  lastProgressAt: number
  ended: boolean
}

export type DingTalkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: DingTalkStateStore
  getClient: (clientId: string) => DingTalkRestClient | null
  getApp: (clientId: string) => DingTalkAppCredential | null
  listConnectedClientIds: () => string[]
  getBotName: (clientId: string) => string
  getRouter: () => DingTalkRouter
  replyJournal?: () => ConnectorReplyJournal | null
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  outboxRetryBaseMs?: number
}

export class DingTalkBridge {
  readonly cards: DingTalkCards
  private readonly deps: DingTalkBridgeDeps
  private readonly now: () => number
  private readonly turns = new Map<string, ActiveTurn[]>()
  private readonly drainer: DingTalkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: DingTalkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.cards = new DingTalkCards({
      stateStore: deps.stateStore,
      now: this.now,
      ...(deps.sleep ? { sleep: deps.sleep } : {})
    })
    this.drainer = new DingTalkReplyDrainer({
      stateStore: deps.stateStore,
      cards: this.cards,
      getClient: deps.getClient,
      listConnectedClientIds: deps.listConnectedClientIds,
      getBotName: deps.getBotName,
      liveCardIds: (clientId) => this.liveCardIds(clientId),
      replyJournal: deps.replyJournal,
      now: this.now,
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      void this.handleSeamEvent(event).catch(() =>
        console.warn('[dingtalk-bridge] seam event error')
      )
    })
  }

  stopWatching(): void {
    this.unwatch?.()
    this.unwatch = null
    this.turns.clear()
    this.drainer.stop()
  }

  clearApp(clientId: string): void {
    for (const [key, queue] of this.turns) {
      if (queue[0]?.clientId === clientId) {
        this.turns.delete(key)
      }
    }
    this.drainer.clearApp(clientId)
  }

  drainReplies(onlyClientId?: string): Promise<void> {
    return this.drainer.drain(onlyClientId)
  }

  private liveCardIds(clientId: string): Set<string> {
    const ids = new Set<string>()
    for (const queue of this.turns.values()) {
      for (const turn of queue) {
        if (turn.clientId === clientId && turn.outTrackId && !turn.ended) {
          ids.add(turn.outTrackId)
        }
      }
    }
    return ids
  }

  async dispatchInbound(
    routed: DingTalkRoutedMessage,
    notify: (text: string) => Promise<void>
  ): Promise<void> {
    const seam = this.deps.seam()
    const client = this.deps.getClient(routed.app.clientId)
    if (!seam || !client) {
      return
    }
    this.startWatching()
    const { message } = routed
    this.deps.stateStore.upsertChat({
      clientId: routed.app.clientId,
      externalId: routed.externalId,
      kind: routed.target.kind,
      openConversationId: message.openConversationId,
      ...(routed.target.kind === 'dm' ? { staffId: routed.target.staffId } : {}),
      ...(message.conversationTitle ? { title: message.conversationTitle } : {}),
      updatedAt: this.now()
    })
    void sendDingTalkEmotion(
      client,
      message.openConversationId,
      message.msgId,
      DINGTALK_EMOTION_THINKING
    ).catch(() => undefined)
    const key = { source: 'dingtalk' as const, externalId: routed.externalId }
    let delivery
    try {
      delivery = await deliverLocalMessage(seam, this.deps.host(), key, message.msgId, {
        agent: routed.bot.agent,
        target: {
          kind: message.conversationType === 'group' ? 'bot' : 'bot-chat',
          botId: routed.bot.id
        },
        prompt: message.text,
        asker: buildDingTalkAsker(routed),
        reply: { account: dingtalkReplyAccount(routed.app.clientId) }
      })
    } catch (error) {
      await notify("Couldn't start on this. Send it again.")
      throw error
    }
    if (delivery.outcome !== 'accepted') {
      void sendDingTalkEmotion(
        client,
        message.openConversationId,
        message.msgId,
        DINGTALK_EMOTION_THINKING,
        true
      ).catch(() => undefined)
      await notify("Couldn't start on this. Send it again.")
      return
    }
    const queue = this.turns.get(routed.externalId) ?? []
    const running = queue.at(-1)
    // Folded into the running turn: its card answers this message too.
    if (delivery.inTurn && running && !running.ended) {
      running.deliveryIds.push(message.msgId)
      if (running.outTrackId) {
        this.cards.addDeliveries(routed.app.clientId, running.outTrackId, [message.msgId])
      }
      return
    }
    const turn: ActiveTurn = {
      clientId: routed.app.clientId,
      deliveryIds: [message.msgId],
      lastProgressAt: this.now(),
      ended: false
    }
    queue.push(turn)
    this.turns.set(routed.externalId, queue)
    // The card is posted only for a turn that really runs: DingTalk cards can't be taken back.
    const outTrackId = await this.cards.open(client, {
      externalId: routed.externalId,
      target: routedTarget(routed),
      deliveryIds: turn.deliveryIds,
      ...(routed.app.cardTemplateId ? { templateId: routed.app.cardTemplateId } : {})
    })
    if (outTrackId) {
      turn.outTrackId = outTrackId
      this.cards.addDeliveries(routed.app.clientId, outTrackId, turn.deliveryIds)
    }
  }

  async answerPrompt(prompt: DingTalkPendingPrompt, optionId: string): Promise<boolean> {
    const seam = this.deps.seam()
    const delivery = seam
      ? await seam.answer(
          this.deps.host(),
          { source: 'dingtalk', externalId: prompt.externalId },
          prompt.promptId,
          optionId
        )
      : null
    return delivery?.outcome === 'accepted'
  }

  async cancelConversation(clientId: string, externalId: string): Promise<boolean> {
    const seam = this.deps.seam()
    const parsed = parseDingTalkConversationExternalId(externalId)
    if (!seam || !parsed || parsed.clientId !== clientId) {
      return false
    }
    const delivery = await seam.cancel(
      this.deps.host(),
      { source: 'dingtalk', externalId },
      `stop_${clientId}_${this.now()}`
    )
    return delivery.outcome === 'accepted'
  }

  private async handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    if (event.kind === 'snapshot' || event.conversation.source !== 'dingtalk') {
      return
    }
    const { externalId } = event.conversation
    const parsed = parseDingTalkConversationExternalId(externalId)
    const client = parsed ? this.deps.getClient(parsed.clientId) : null
    if (!parsed || !client) {
      return
    }
    const router = this.deps.getRouter()
    if (event.kind === 'prompt') {
      if (event.answered) {
        router.clearPrompt(externalId, event.prompt.promptId)
        return
      }
      await this.postPrompt(client, parsed.clientId, externalId, event.prompt)
      return
    }
    const queue = this.turns.get(externalId)
    if (event.kind === 'activity') {
      const turn = queue?.at(-1)
      const now = this.now()
      if (!turn?.outTrackId || turn.ended || now - turn.lastProgressAt < PROGRESS_THROTTLE_MS) {
        return
      }
      turn.lastProgressAt = now
      this.cards.progress(client, turn.outTrackId, event.text ?? 'Working…')
      return
    }
    if (event.kind === 'turn-ended') {
      router.clearPrompt(externalId)
      const ended = queue?.shift()
      if (ended) {
        ended.ended = true
      }
      if (queue && queue.length === 0) {
        this.turns.delete(externalId)
      }
      // The answer arrives through the reply outbox; wake it now in case it is already filled.
      void this.drainer.drain(parsed.clientId)
    }
  }

  private async postPrompt(
    client: DingTalkRestClient,
    clientId: string,
    externalId: string,
    prompt: ConnectorPrompt
  ): Promise<void> {
    const router = this.deps.getRouter()
    if (router.pendingPrompt(externalId)?.promptId === prompt.promptId) {
      return
    }
    const parsed = parseDingTalkConversationExternalId(externalId)
    if (!parsed || prompt.kind === 'unsupported') {
      return
    }
    const code = Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '0')
    // Robots only hear group messages that @mention them, so a group answer must mention it too.
    const mention =
      parsed.kind === 'group'
        ? (this.deps.getApp(clientId)?.robotName ?? this.deps.getBotName(clientId))
        : null
    const text = dingtalkPromptText(prompt, code, mention)
    if (!text) {
      return
    }
    router.registerPrompt({
      clientId,
      externalId,
      promptId: prompt.promptId,
      code,
      optionIds: prompt.options.map((option) => option.id),
      ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca'
    })
    const target: DingTalkTarget =
      parsed.kind === 'dm'
        ? { kind: 'dm', staffId: parsed.staffId }
        : { kind: 'group', openConversationId: parsed.openConversationId }
    await client.sendMarkdown(target, 'Needs your answer', text).catch(() => {
      router.clearPrompt(externalId, prompt.promptId)
    })
  }
}
