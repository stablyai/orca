// Direct 1:1 appId -> botId router, Who-can-ask authorization, 1/hr notice cap, and card callbacks.
import {
  canActOnLocalConversation,
  localGroupAllowed,
  localTurnAwayNotice,
  localSenderRole,
  takeLocalNotice
} from '../external-conversations/local-connector-admission'
import type { Bot } from '../../shared/bot-types'
import { UNSUPPORTED_ATTACHMENT_NOTICE } from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments } from './lark-attachments'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { buildResolvedPromptCard } from './lark-cards'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkString } from './lark-http-transport'
import { extractLarkMessageText, parseLarkConversationExternalId } from './lark-message-text'
import { LarkPairingCodeBook } from './lark-pairing-codes'
import type { LarkBufferedLine, LarkPendingPrompt, LarkRouterDeps } from './lark-router-types'
import { runSerializedByKey } from './lark-topic-turn'
import type {
  LarkCardActionEvent,
  LarkCardActionResponse,
  LarkInboundMessageEvent
} from './lark-ws-events'

export type {
  LarkBufferedLine,
  LarkPendingPrompt,
  LarkRoutedMessage,
  LarkRouterDeps
} from './lark-router-types'
export { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
export {
  DEFAULT_PAIRING_CODE_TTL_MS,
  MAX_PAIRING_ATTEMPTS_PER_CODE,
  MAX_PAIRING_ATTEMPTS_PER_SENDER
} from './lark-pairing-codes'

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const MAX_TEAMMATE_CONTEXT_LINES = 20

const toast = (type: 'info' | 'success' | 'warning', content: string): LarkCardActionResponse => ({
  toast: { type, content }
})

const staleCardResponse = (title: string, content: string): LarkCardActionResponse => ({
  toast: { type: 'info', content },
  card: { type: 'raw', data: buildResolvedPromptCard({ title, resolutionText: content }) }
})

export class LarkRouter {
  private readonly deps: LarkRouterDeps
  private readonly now: () => number
  private readonly noticeCooldown = new Map<string, number>()
  private readonly teammateContext = new Map<string, LarkBufferedLine[]>()
  private readonly topicQueues = new Map<string, Promise<void>>()
  private readonly pairingCodes: LarkPairingCodeBook
  readonly promptCards = new ConnectorPromptCards<LarkPendingPrompt>(
    (card) => `${card.appId}:${card.openMessageId}`
  )

  constructor(deps: LarkRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new LarkPairingCodeBook(this.now)
  }

  setPairingCode = (appId: string, code: string): void => this.pairingCodes.set(appId, code)
  getActivePairingCode = (appId: string): string | undefined => this.pairingCodes.getActive(appId)
  ensurePairingCode = (appId: string): string | undefined => this.pairingCodes.ensure(appId)
  clearPairingCode = (appId: string): void => this.pairingCodes.clear(appId)

  clearAppMemory(appId: string): void {
    const prefix = `${appId}:`
    this.pairingCodes.clear(appId)
    for (const map of [this.noticeCooldown, this.teammateContext, this.topicQueues]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) {
          map.delete(key)
        }
      }
    }
    this.promptCards.clear(prefix)
  }

  async handleMessage(event: LarkInboundMessageEvent): Promise<void> {
    const app = this.deps.getApp(event.appId)
    const bot = app ? this.deps.getBot(app.botId) : null
    if (
      !app ||
      !bot ||
      event.senderType !== 'user' ||
      !event.senderOpenId ||
      event.senderOpenId === app.botOpenId
    ) {
      return
    }
    this.deps.stateStore.recordSeenPerson(app.appId, event.senderOpenId, '', this.now())
    const text = extractLarkMessageText(event.msgType, event.content, event.mentions, app.botOpenId)
    const personalRole = localSenderRole(
      bot,
      'lark',
      app.appId,
      app.ownerOpenId,
      event.senderOpenId
    )

    if (event.chatType === 'p2p') {
      if (text !== null && !bot.paused && (await this.tryManualOwnerPairing(app, event, text))) {
        return
      }
      await this.routeTopLevel(app, bot, event, text, personalRole, false)
      return
    }
    if (event.chatType !== 'group') {
      return
    }
    const run = () => this.handleGroupMessage(app, bot, event, text, personalRole)
    await (event.threadId
      ? runSerializedByKey(this.topicQueues, `${app.appId}:${event.threadId}`, run)
      : run())
  }

  private async handleGroupMessage(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null,
    personalRole: 'owner' | 'member' | null
  ): Promise<void> {
    const mentionedBot = Boolean(
      app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
    )
    const role =
      personalRole ??
      (mentionedBot && localGroupAllowed(bot, 'lark', app.appId, event.chatId) ? 'member' : null)
    const thread = this.deps.stateStore.findThread(app.appId, {
      threadId: event.threadId,
      rootMessageId: event.rootId
    })
    if (!thread) {
      if (mentionedBot) {
        await this.routeTopLevel(app, bot, event, text, role, true, mentionedBot)
      }
      return
    }
    const ctxKey = `${app.appId}:${thread.threadId}`
    if (bot.paused) {
      return this.maybeSendNotice(app, bot, role, event)
    }
    if (!role) {
      if (mentionedBot) {
        await this.maybeSendNotice(app, bot, role, event)
      } else if (text) {
        const list = this.teammateContext.get(ctxKey) ?? []
        list.push({ userId: event.senderOpenId, text })
        if (list.length > MAX_TEAMMATE_CONTEXT_LINES) {
          list.shift()
        }
        this.teammateContext.set(ctxKey, list)
      }
      return
    }
    if (!(await this.hasDeliverablePayload(app, event, text))) {
      return
    }
    const teammateContext = this.teammateContext.get(ctxKey) ?? []
    this.teammateContext.delete(ctxKey)
    try {
      await this.deps.onAuthorizedMessage({
        app,
        bot,
        event,
        text: text ?? '',
        role,
        isGroup: true,
        mentionedBot,
        existingThreadId: thread.threadId,
        existingRootMessageId: thread.rootMessageId,
        teammateContext
      })
    } catch (error) {
      const restored = [...teammateContext, ...(this.teammateContext.get(ctxKey) ?? [])]
      this.teammateContext.set(ctxKey, restored.slice(-MAX_TEAMMATE_CONTEXT_LINES))
      throw error
    }
  }

  async handleCardAction(event: LarkCardActionEvent): Promise<LarkCardActionResponse> {
    const app = this.deps.getApp(event.appId)
    const bot = app ? this.deps.getBot(app.botId) : null
    if (!app || !bot) {
      return toast('warning', 'This bot is no longer connected.')
    }
    const action = asLarkString(event.actionValue.action)
    const allowed = canActOnLocalConversation(
      bot,
      'lark',
      app.appId,
      app.ownerOpenId,
      event.operatorOpenId
    )
    if (action === 'stop') {
      if (!allowed) {
        return toast('warning', `Only authorized members can stop ${bot.name}.`)
      }
      const externalId = asLarkString(event.actionValue.externalId)
      const parsed = externalId ? parseLarkConversationExternalId(externalId) : null
      if (!externalId || !parsed || parsed.appId !== app.appId) {
        return toast('warning', 'This stop button does not belong to this bot.')
      }
      const stopped = await this.deps.onStopRequested?.(app.appId, externalId)
      return stopped ? toast('info', 'Stopping…') : toast('info', 'No active turn to stop.')
    }
    if (action !== 'answer') {
      return toast('info', 'Action received.')
    }
    if (!allowed) {
      return toast('warning', `Only authorized members can answer ${bot.name}.`)
    }
    const mapKey = `${event.appId}:${event.openMessageId}`
    const prompt = this.promptCards.find(mapKey)
    const optionId = asLarkString(event.actionValue.optionId)
    if (!prompt || !optionId) {
      return staleCardResponse(prompt?.title ?? bot.name, 'This prompt is no longer pending.')
    }
    const role =
      localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, event.operatorOpenId) ?? 'member'
    const settled = await this.deps.onPromptAnswer?.(prompt, optionId, event.operatorOpenId, role)
    if (settled) {
      this.promptCards.drop(prompt)
      return toast('success', 'Response sent.')
    }
    return this.promptCards.find(mapKey)
      ? toast('info', 'This prompt is no longer pending.')
      : staleCardResponse(prompt.title, 'This prompt is no longer pending.')
  }

  private async tryManualOwnerPairing(
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string
  ): Promise<boolean> {
    if (
      !this.pairingCodes.consumeMatch(app.appId, event.senderOpenId, text, Boolean(app.ownerOpenId))
    ) {
      return false
    }
    await this.deps.onOwnerPaired?.(app, event.senderOpenId, event.chatId)
    return true
  }

  private async routeTopLevel(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null,
    role: 'owner' | 'member' | null,
    isGroup: boolean,
    mentionedBot = false
  ): Promise<void> {
    if (!role || bot.paused) {
      await this.maybeSendNotice(app, bot, role, event)
      return
    }
    if (!(await this.hasDeliverablePayload(app, event, text))) {
      return
    }
    await this.deps.onAuthorizedMessage({
      app,
      bot,
      event,
      text: text ?? '',
      role,
      isGroup,
      ...(mentionedBot ? { mentionedBot } : {}),
      teammateContext: []
    })
  }

  private async hasDeliverablePayload(
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string | null
  ): Promise<boolean> {
    const attachments = listLarkMessageAttachments(event.msgType, event.content)
    if (text !== null || attachments.some((a) => a.kind !== 'unsupported')) {
      return true
    }
    if (attachments.length > 0) {
      await this.deps.sendNote?.(app, event, UNSUPPORTED_ATTACHMENT_NOTICE)
    }
    return false
  }

  private async maybeSendNotice(
    app: LarkAppCredential,
    bot: Bot,
    role: 'owner' | 'member' | null,
    event: LarkInboundMessageEvent
  ): Promise<void> {
    const text = localTurnAwayNotice(bot, role)
    const key = `${app.appId}:${event.chatId}:${event.senderOpenId}:${bot.paused ? 'paused' : 'unauthorized'}`
    const now = this.now()
    for (const [k, sentAt] of this.noticeCooldown) {
      if (now - sentAt >= NOTICE_COOLDOWN_MS) {
        this.noticeCooldown.delete(k)
      }
    }
    if (!text || !takeLocalNotice(this.noticeCooldown, key, now)) {
      return
    }
    if ((await this.deps.sendNotice(app, event, text)) === false) {
      this.noticeCooldown.delete(key)
    }
  }
}
