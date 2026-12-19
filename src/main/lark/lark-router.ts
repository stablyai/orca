// Direct 1:1 appId -> botId router, card callbacks, and manual owner pairing over shared admission.
import type { Bot } from '../../shared/bot-types'
import { canActOnLocalConversation, LocalConnectorAdmission } from '../local-connectors/admission'
import { UNSUPPORTED_ATTACHMENT_NOTICE } from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments } from './lark-attachments'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import {
  dispatchLarkGroupBotMessage,
  isLarkBotSender,
  LarkBotHopTracker,
  larkBotHopScopeId
} from './lark-bot-handoff'
import { buildResolvedPromptCard } from './lark-cards'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkNumber, asLarkString } from './lark-http-transport'
import {
  extractLarkMessageText,
  isLarkAddressedToOther,
  parseLarkConversationExternalId
} from './lark-message-text'
import { LarkPairingCodeBook } from './lark-pairing-codes'
import type { LarkAuthorizedDispatch, LarkPendingPrompt, LarkRouterDeps } from './lark-router-types'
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
export { DEFAULT_MAX_CONSECUTIVE_BOT_HOPS } from './lark-bot-handoff'
export { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
export {
  DEFAULT_PAIRING_CODE_TTL_MS,
  MAX_PAIRING_ATTEMPTS_PER_CODE,
  MAX_PAIRING_ATTEMPTS_PER_SENDER
} from './lark-pairing-codes'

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
  private readonly admission: LocalConnectorAdmission
  private readonly topicQueues = new Map<string, Promise<void>>()
  private readonly botHops: LarkBotHopTracker
  private readonly pairingCodes: LarkPairingCodeBook
  readonly promptCards = new ConnectorPromptCards<LarkPendingPrompt>(
    (card) => `${card.appId}:${card.openMessageId}`
  )

  constructor(deps: LarkRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.admission = new LocalConnectorAdmission('lark', { now: this.now })
    this.botHops = new LarkBotHopTracker(deps.maxConsecutiveBotHops)
    this.pairingCodes = new LarkPairingCodeBook(this.now)
  }

  setPairingCode = (appId: string, code: string): void => this.pairingCodes.set(appId, code)
  getActivePairingCode = (appId: string): string | undefined => this.pairingCodes.getActive(appId)
  ensurePairingCode = (appId: string): string | undefined => this.pairingCodes.ensure(appId)
  clearPairingCode = (appId: string): void => this.pairingCodes.clear(appId)

  clearAppMemory(appId: string): void {
    const prefix = `${appId}:`
    this.pairingCodes.clear(appId)
    this.admission.clearAccount(appId)
    this.botHops.clearApp(appId)
    for (const key of this.topicQueues.keys()) {
      if (key.startsWith(prefix)) {
        this.topicQueues.delete(key)
      }
    }
    this.promptCards.clear(prefix)
  }

  async handleMessage(event: LarkInboundMessageEvent): Promise<void> {
    const app = this.deps.getApp(event.appId)
    const bot = app ? this.deps.getBot(app.botId) : null
    const isBotSender = isLarkBotSender(event.senderType)
    const author = { id: event.senderOpenId, fromBot: event.senderType !== 'user' }
    if (
      !app ||
      !bot ||
      (isBotSender
        ? !event.senderOpenId || event.senderOpenId === app.botOpenId
        : this.admission.isIgnoredSender(author, app.botOpenId))
    ) {
      return
    }
    if (!isBotSender) {
      this.deps.stateStore.recordSeenPerson(app.appId, event.senderOpenId, '', this.now())
    }
    const text = extractLarkMessageText(event.msgType, event.content, event.mentions, app.botOpenId)
    if (event.chatType === 'p2p') {
      if (isBotSender) {
        return
      }
      if (text !== null && !bot.paused && (await this.tryManualOwnerPairing(app, event, text))) {
        return
      }
      await this.routeAdmitted(app, bot, event, author, text, false)
      return
    }
    if (event.chatType !== 'group') {
      return
    }
    const run = () =>
      isBotSender
        ? this.handleGroupBotMessage(app, bot, event, text)
        : this.routeAdmitted(app, bot, event, author, text, true)
    await (event.threadId
      ? runSerializedByKey(this.topicQueues, `${app.appId}:${event.threadId}`, run)
      : run())
  }

  private async routeAdmitted(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    author: { id: string; fromBot: boolean },
    text: string | null,
    isGroup: boolean
  ): Promise<void> {
    const mentionedBot = Boolean(
      app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
    )
    const thread = isGroup
      ? this.deps.stateStore.findThread(app.appId, {
          threadId: event.threadId,
          rootMessageId: event.rootId
        })
      : null
    if (isGroup) {
      this.botHops.resetThread(app.appId, larkBotHopScopeId(thread, event))
    }
    const attachments =
      text === null ? listLarkMessageAttachments(event.msgType, event.content) : []
    const decision = this.admission.evaluate(bot, app.ownerOpenId, {
      accountId: app.appId,
      botSenderId: app.botOpenId,
      place: { kind: isGroup ? 'group' : 'dm', chatId: event.chatId, threadId: thread?.threadId },
      author,
      text,
      hasContent: text !== null || attachments.some((a) => a.kind !== 'unsupported'),
      mentioned: mentionedBot,
      addressedToOther: isGroup && isLarkAddressedToOther(event.mentions, app.botOpenId),
      bufferTeammate: Boolean(thread)
    })
    if (decision.kind === 'notice') {
      if ((await this.deps.sendNotice(app, event, decision.text)) === false) {
        decision.releaseNotice()
      }
      return
    }
    if (decision.kind === 'no_content') {
      if (attachments.length > 0) {
        await this.deps.sendNote?.(app, event, UNSUPPORTED_ATTACHMENT_NOTICE)
      }
      return
    }
    if (decision.kind !== 'admit') {
      return
    }
    await this.dispatchAuthorized(app, bot, event, text, {
      role: decision.role,
      isGroup,
      mentionedBot,
      thread,
      teammateContext: decision.teammateContext,
      restoreTeammateContext: decision.restoreTeammateContext
    })
  }

  private handleGroupBotMessage(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null
  ): Promise<void> {
    return dispatchLarkGroupBotMessage(
      {
        stateStore: this.deps.stateStore,
        admission: this.admission,
        botHops: this.botHops,
        now: this.now,
        sendNote: this.deps.sendNote
      },
      { app, bot, event, text },
      (details) => this.dispatchAuthorized(app, bot, event, text, details)
    )
  }

  private async dispatchAuthorized(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null,
    details: LarkAuthorizedDispatch
  ): Promise<void> {
    const { role, isGroup, mentionedBot, thread, senderName, teammateContext } = details
    try {
      await this.deps.onAuthorizedMessage({
        app,
        bot,
        event,
        text: text ?? '',
        role,
        ...(senderName ? { senderName } : {}),
        isGroup,
        ...(isGroup && (thread || mentionedBot) ? { mentionedBot } : {}),
        ...(thread
          ? { existingThreadId: thread.threadId, existingRootMessageId: thread.rootMessageId }
          : {}),
        teammateContext
      })
    } catch (error) {
      details.restoreTeammateContext()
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
      const rawTurnId = asLarkString(event.actionValue.turnId)
      const turnId =
        rawTurnId !== undefined && /^\d+$/.test(rawTurnId)
          ? Number(rawTurnId)
          : asLarkNumber(event.actionValue.turnId)
      const stopped = await this.deps.onStopRequested?.(
        app.appId,
        externalId,
        event.openMessageId,
        turnId
      )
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
      return staleCardResponse(prompt?.title ?? bot.name, 'This prompt has already been resolved.')
    }
    const settled = await this.deps.onPromptAnswer?.(prompt, optionId, event.operatorOpenId)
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
}
