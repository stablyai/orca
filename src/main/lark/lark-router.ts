// Direct 1:1 appId -> botId router, card callbacks, and manual owner pairing over shared admission.
import { botLarkApps, type Bot } from '#shared/bot-types'
import { LocalConnectorAdmission } from '../local-connectors/admission'
import { localSenderRole, refusedText } from '../local-connectors/sender-role'
import { UNSUPPORTED_ATTACHMENT_NOTICE } from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments } from './lark-attachments'
import { localItemCards, parseBotItemCardKey } from '../bots/items/bot-item-local-cards'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { larkToast as toast, openLarkQuestionCard, staleLarkCard } from './lark-card-tap-responses'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkNumber, asLarkString } from './lark-http-transport'
import {
  extractLarkMessageText,
  findLarkGroupThread,
  isLarkAddressedToOther,
  larkConversationExternalId,
  larkReplyAccount,
  parseLarkConversationExternalId
} from './lark-message-text'
import { findLarkPersonName } from './lark-identity-lookup'
import { isLarkStopWord } from './lark-group-stream'
import { LarkPairingCodeBook } from './lark-pairing-codes'
import { larkConnectionNow, larkRoleNow } from './lark-role-now'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'
import type { LarkThreadRecord } from './lark-state-store'
import { runSerializedByKey } from './lark-topic-turn'
import type {
  LarkCardActionEvent,
  LarkCardActionResponse,
  LarkInboundMessageEvent
} from './lark-ws-events'

export type { LarkPendingPrompt, LarkRoutedMessage, LarkRouterDeps } from './lark-router-types'
export { larkConversationExternalId } from './lark-message-text'
export { DEFAULT_PAIRING_CODE_TTL_MS } from './lark-pairing-codes'

const mentionsApp = (app: LarkAppCredential, event: LarkInboundMessageEvent): boolean =>
  Boolean(app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId))

export class LarkRouter {
  private readonly deps: LarkRouterDeps
  private readonly now: () => number
  private readonly admission: LocalConnectorAdmission
  private readonly topicQueues = new Map<string, Promise<void>>()
  /** Group messages that mention no one of ours, while they are handled: one may start a run. */
  private readonly starting = new Map<string, Promise<void>>()
  private readonly pairingCodes: LarkPairingCodeBook
  readonly promptCards = new ConnectorPromptCards<LarkPendingPrompt>(
    (card) => `${card.appId}:${card.openMessageId}`
  )

  constructor(deps: LarkRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.admission = new LocalConnectorAdmission('lark', { now: this.now })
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
    const author = { id: event.senderOpenId, fromBot: event.senderType !== 'user' }
    if (!app || !bot) {
      return
    }
    const namedInGroup = event.chatType === 'group' && mentionsApp(app, event)
    if (this.admission.isIgnoredSender(author, { botSenderId: app.botOpenId, namedInGroup })) {
      return
    }
    if (!author.fromBot) {
      this.deps.stateStore.recordSeenPerson(
        app.appId,
        event.senderOpenId,
        '',
        this.now(),
        event.chatType === 'p2p' ? event.chatId : undefined
      )
    }
    const text = extractLarkMessageText(event.msgType, event.content, event.mentions, app.botOpenId)
    if (event.chatType === 'p2p') {
      if (!bot.paused && (await this.tryManualOwnerPairing(app, event, text))) {
        return
      }
      await this.inTopicOrder(event, (onQueued) =>
        this.routeAdmitted(app, event, author, text, false, onQueued)
      )
      return
    }
    if (event.chatType !== 'group') {
      return
    }
    // Started on arrival, so the lookups of one topic overlap; awaited in its queue to keep the order.
    const asking = this.deps.asAsker?.(event)
    const run = async (onQueued?: () => void): Promise<void> => {
      const asked = (await asking) ?? event
      const from = asked.writtenFor && this.deps.getApp(asked.writtenFor.appId)
      // An assistant never asks itself through another app of its own.
      if (from?.botId !== app.botId) {
        await this.routeAdmitted(app, asked, author, text, true, onQueued)
      }
    }
    if (event.rootId || event.threadId || mentionsApp(app, event)) {
      // A reply waits for the run its message may be starting; in a topic, its queue does that.
      await this.inTopicOrder(event, async (onQueued) => {
        await this.starting.get(`${app.appId}:${event.rootId}`)
        await run(onQueued)
      })
      return
    }
    await runSerializedByKey(this.starting, `${app.appId}:${event.messageId}`, () => run())
  }

  private inTopicOrder(
    event: LarkInboundMessageEvent,
    run: (onQueued?: () => void) => Promise<void>
  ): Promise<void> {
    const { appId, chatId, chatType, threadId, rootId, messageId } = event
    const known = chatType === 'p2p' ? null : findLarkGroupThread(this.deps.stateStore, event)
    // A chain of quotes, with the thread on its question, goes by the message its quotes name as first.
    const ownQueue = known ? known.threadId.startsWith('omt_') || known.openedByRun : true
    const topicId = ownQueue ? threadId : undefined
    const chain = known?.rootMessageId ?? (rootId || messageId)
    const key = topicId || (chatType === 'p2p' ? chatId : chain)
    // The question a new thread is on may still be loading, and its chat goes on in the thread.
    const question = topicId && !known && this.topicQueues.get(`${appId}:${rootId}`)
    // A topic never releases early: its next message looks for the chat this one opens.
    return runSerializedByKey(this.topicQueues, `${appId}:${key}`, async (release) => {
      await question
      return run(topicId ? undefined : release)
    })
  }

  /** The thread a group message continues; a run that failed to start leaves its thread to people. */
  private openThreadOf(event: LarkInboundMessageEvent): LarkThreadRecord | null {
    const thread = findLarkGroupThread(this.deps.stateStore, event)
    return thread?.openedByRun &&
      !this.deps.hasChat?.(larkConversationExternalId(thread.appId, thread.threadId))
      ? null
      : thread
  }

  roleNow = (routed: LarkRoutedMessage) => larkRoleNow(this.deps, routed)

  /** A person's new message, unless it's a reply or asks the bot through another of its apps. */
  private async passOnUnasked(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent,
    text: string | null,
    hasAttachments: boolean
  ): Promise<void> {
    const { onUnaskedMessage } = this.deps
    // Each app sees other open_ids, so only a mention of the bot's other app is told by its name.
    const names = botLarkApps(bot)
      .filter((each) => each.appId !== app.appId || !app.botOpenId)
      .map((each) => each.botName)
    if (
      !onUnaskedMessage ||
      (!text && !hasAttachments) ||
      event.rootId ||
      event.parentId ||
      event.mentions.some(({ name }) => name && names.includes(name))
    ) {
      return
    }
    await onUnaskedMessage({ app, bot, event, text: text ?? '' })
  }

  /** Whether the word "stop" needs nothing more: it stopped the chain, or was said to a colleague. */
  private async stopsChain(
    asker: Parameters<typeof larkRoleNow>[1],
    { appId, threadId }: LarkThreadRecord,
    toAssistant: boolean
  ): Promise<boolean> {
    if (!larkRoleNow(this.deps, asker)) {
      return false
    }
    const id = larkConversationExternalId(appId, threadId)
    // Not to the assistant, it stops only the open request it quotes.
    const request = toAssistant ? undefined : (asker.event.parentId ?? '')
    const stop = this.deps.onStopRequested?.(appId, id, undefined, undefined, request)
    return Boolean(await stop) || !toAssistant
  }

  /** Only new, unaddressed human messages can opt into the normal mention path. */
  private async withoutMentionAllowed(
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    hasContent: boolean
  ) {
    if (
      event.chatType !== 'group' ||
      event.threadId ||
      event.parentId ||
      event.rootId ||
      event.senderType !== 'user' ||
      event.writtenFor ||
      event.mentions.length ||
      event.msgType === 'system' ||
      !hasContent
    ) {
      return false
    }
    const now = larkConnectionNow(this.deps, app)
    if (!now) {
      return false
    }
    const request = { ...now, event, isGroup: true, mentionedBot: true, withoutMention: true }
    if (
      !larkRoleNow(this.deps, request) ||
      !(await this.deps.isFlatGroup?.(app.appId, event.chatId).catch(() => false))
    ) {
      return false
    }
    // A rule, the sender's access or the installation may have changed during the read.
    return !!larkRoleNow(this.deps, request)
  }

  private async routeAdmitted(
    receivedBy: LarkAppCredential,
    event: LarkInboundMessageEvent,
    author: { id: string; fromBot: boolean },
    text: string | null,
    isGroup: boolean,
    onQueued?: () => void
  ): Promise<void> {
    const attachments =
      text === null ? listLarkMessageAttachments(event.msgType, event.content) : []
    const hasContent = text !== null || attachments.some((a) => a.kind !== 'unsupported')
    const withoutMention = await this.withoutMentionAllowed(
      receivedBy,
      event,
      hasContent && text !== ''
    )
    const now = larkConnectionNow(this.deps, receivedBy)
    if (!now) {
      return
    }
    const { app, bot } = now
    const mentionedBot = withoutMention || mentionsApp(app, event)
    const thread = isGroup ? this.openThreadOf(event) : null
    const inChain = event.threadId ? null : thread
    // People also quote each other. When Lark can't say whom, it counts as neither: like a follow-up
    // in a thread, which never wakes a chat that was left nor answers a stranger.
    // A quote of the assistant that names only other people is for them.
    const toOther = isGroup && isLarkAddressedToOther(event.mentions, app.botOpenId)
    const quotedBot =
      inChain && !mentionedBot && !toOther
        ? await this.deps.quotesAssistant?.(app, event)
        : undefined
    if (inChain && isLarkStopWord(text ?? '')) {
      const asker = { app, bot, event, isGroup, mentionedBot: true }
      if (await this.stopsChain(asker, inChain, mentionedBot || quotedBot === true)) {
        return
      }
    }
    const muteThreadId = isGroup ? (thread?.threadId ?? event.threadId ?? event.rootId) : undefined
    const decision = await this.admission.evaluateThread(bot, app.ownerOpenId, {
      accountId: app.appId,
      botSenderId: app.botOpenId,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: event.chatId,
        threadId: thread?.threadId,
        externalId: muteThreadId ? larkConversationExternalId(app.appId, muteThreadId) : undefined
      },
      author,
      text,
      hasContent,
      mentioned: mentionedBot || quotedBot === true,
      addressedToOther: toOther || quotedBot === false,
      bufferTeammate: Boolean(thread),
      conversationId: thread?.rootMessageId ?? event.rootId ?? event.messageId,
      writtenFor: event.writtenFor?.openId
    })
    if (decision.kind === 'notice') {
      if ((await this.deps.sendNotice(app, event, decision.text, decision.noticeKind)) === false) {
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
      if (decision.kind === 'ignore' && !decision.muted && isGroup && !mentionedBot) {
        await this.passOnUnasked(app, bot, event, text, attachments.length > 0)
      }
      return
    }
    if (await this.deps.isMessageGone?.(event)) {
      return
    }
    try {
      const routed: LarkRoutedMessage = {
        app,
        bot,
        ...(event.writtenFor
          ? {
              event: { ...event, senderOpenId: event.writtenFor.openId, senderType: 'user' },
              via: { userId: author.id, name: event.writtenFor.botName }
            }
          : { event }),
        senderName:
          findLarkPersonName(app.appId, event.writtenFor?.openId ?? author.id, {
            app,
            bots: [bot],
            stateStore: this.deps.stateStore
          }) ?? undefined,
        text: text ?? '',
        role: decision.role,
        isGroup,
        ...(isGroup && (thread || mentionedBot) ? { mentionedBot } : {}),
        ...(withoutMention ? { withoutMention } : {}),
        ...(quotedBot ? { quotedBot } : {}),
        ...(thread
          ? { existingThreadId: thread.threadId, existingRootMessageId: thread.rootMessageId }
          : {}),
        teammateContext: [],
        ...(onQueued ? { onQueued } : {})
      }
      if (!(await this.deps.answeredByTyping?.(routed))) {
        routed.teammateContext = decision.takeTeammateContext()
        await this.deps.onAuthorizedMessage(routed)
      }
    } catch (error) {
      decision.restoreTeammateContext()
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
    const role = localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, event.operatorOpenId)
    if (action === 'stop') {
      if (!role) {
        return toast('warning', refusedText('stop this'))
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
    if (!role) {
      return toast('warning', refusedText('answer'))
    }
    const itemKey = asLarkString(event.actionValue.promptId)
    if (itemKey && parseBotItemCardKey(itemKey)) {
      const picked = asLarkString(event.actionValue.optionId) ?? ''
      const answered = await localItemCards()?.answer({
        key: itemKey,
        index: /^\d+$/.test(picked) ? Number(picked) : -1,
        ref: event.openMessageId,
        account: larkReplyAccount(app.appId),
        botId: bot.id,
        userId: event.operatorOpenId,
        name: findLarkPersonName(app.appId, event.operatorOpenId, {
          app,
          bots: [bot],
          stateStore: this.deps.stateStore
        }),
        role
      })
      return answered
        ? toast('success', 'Response sent.')
        : toast('info', 'This prompt is no longer pending.')
    }
    const mapKey = `${event.appId}:${event.openMessageId}`
    const prompt = this.promptCards.find(mapKey)
    const optionId = asLarkString(event.actionValue.optionId)
    if (!prompt || !optionId) {
      if (this.promptCards.isSettled(mapKey)) {
        return toast('info', 'This prompt is no longer pending.')
      }
      const promptId = asLarkString(event.actionValue.promptId)
      const externalId =
        asLarkString(event.actionValue.externalId) ??
        larkConversationExternalId(event.appId, event.openChatId)
      const open = promptId
        ? await this.deps.onStalePromptTap?.(event.appId, externalId, promptId).catch(() => null)
        : null
      this.promptCards.markSettled(mapKey)
      return open
        ? openLarkQuestionCard(this.deps.stateStore, externalId, open)
        : staleLarkCard(prompt?.title ?? bot.name)
    }
    const settled = await this.deps.onPromptAnswer?.(prompt, optionId, event.operatorOpenId, {
      role,
      bindingId: app.installationId
    })
    if (settled) {
      this.promptCards.drop(prompt)
      return toast('success', 'Response sent.')
    }
    if (this.promptCards.find(mapKey) || this.promptCards.isSettled(mapKey)) {
      return toast('info', 'This prompt is no longer pending.')
    }
    this.promptCards.markSettled(mapKey)
    return staleLarkCard(prompt.title)
  }

  private async tryManualOwnerPairing(
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string | null
  ): Promise<boolean> {
    if (
      text === null ||
      !this.pairingCodes.consumeMatch(app.appId, event.senderOpenId, text, Boolean(app.ownerOpenId))
    ) {
      return false
    }
    await this.deps.onOwnerPaired?.(app, event.senderOpenId, event.chatId)
    return true
  }
}
