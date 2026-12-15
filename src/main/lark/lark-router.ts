// Direct 1:1 appId -> botId router, Who-can-ask authorization, 1/hr notice cap, and card callbacks.
import {
  canActOnLocalConversation,
  localSenderRole
} from '../external-conversations/local-connector-admission'
import type { Bot } from '../../shared/bot-types'
import { larkGroupMode } from '../../shared/connector-bot-lark-contract'
import { UNSUPPORTED_ATTACHMENT_NOTICE } from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments } from './lark-attachments'
import { buildResolvedPromptCard } from './lark-cards'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkString } from './lark-http-transport'
import { extractLarkMessageText, parseLarkConversationExternalId } from './lark-message-text'
import {
  DEFAULT_PAIRING_CODE_TTL_MS,
  LarkPairingCodeBook,
  MAX_PAIRING_ATTEMPTS_PER_CODE,
  MAX_PAIRING_ATTEMPTS_PER_SENDER
} from './lark-pairing-codes'
import type { LarkBufferedLine, LarkPendingPrompt, LarkRouterDeps } from './lark-router-types'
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

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const MAX_TEAMMATE_CONTEXT_LINES = 20
export {
  DEFAULT_PAIRING_CODE_TTL_MS,
  MAX_PAIRING_ATTEMPTS_PER_CODE,
  MAX_PAIRING_ATTEMPTS_PER_SENDER
}

function deletePrefixedKeys(map: Map<string, unknown>, prefix: string): void {
  for (const key of map.keys()) {
    if (key.startsWith(prefix)) {
      map.delete(key)
    }
  }
}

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
  private readonly pairingCodes: LarkPairingCodeBook
  private readonly pendingPrompts = new Map<string, LarkPendingPrompt>()

  constructor(deps: LarkRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new LarkPairingCodeBook(this.now)
  }

  setPairingCode(appId: string, code: string): void {
    this.pairingCodes.set(appId, code)
  }

  getActivePairingCode(appId: string): string | undefined {
    return this.pairingCodes.getActive(appId)
  }

  ensurePairingCode(appId: string): string | undefined {
    return this.pairingCodes.ensure(appId)
  }

  clearPairingCode(appId: string): void {
    this.pairingCodes.clear(appId)
  }

  registerPendingPrompt(prompt: LarkPendingPrompt): void {
    this.pendingPrompts.set(`${prompt.appId}:${prompt.openMessageId}`, prompt)
  }

  hasPendingPrompt(externalId: string, promptId: string): boolean {
    return [...this.pendingPrompts.values()].some(
      (entry) => entry.externalId === externalId && entry.promptId === promptId
    )
  }

  takePendingPrompts(
    externalId: string,
    match: (entry: LarkPendingPrompt) => boolean = () => true
  ): LarkPendingPrompt[] {
    const taken: LarkPendingPrompt[] = []
    for (const [key, entry] of this.pendingPrompts) {
      if (entry.externalId === externalId && match(entry)) {
        this.pendingPrompts.delete(key)
        taken.push(entry)
      }
    }
    return taken
  }

  clearAppMemory(appId: string): void {
    const prefix = `${appId}:`
    this.pairingCodes.clear(appId)
    deletePrefixedKeys(this.noticeCooldown, prefix)
    deletePrefixedKeys(this.teammateContext, prefix)
    deletePrefixedKeys(this.pendingPrompts, prefix)
  }

  async handleMessage(event: LarkInboundMessageEvent): Promise<void> {
    const app = this.deps.getApp(event.appId)
    const bot = app ? this.deps.getBot(app.botId) : null
    if (
      !app ||
      !bot ||
      bot.paused ||
      event.senderType !== 'user' ||
      !event.senderOpenId ||
      event.senderOpenId === app.botOpenId
    ) {
      return
    }
    if (event.chatType !== 'p2p' && event.chatType !== 'group') {
      return
    }
    const mentionOnly = larkGroupMode(app.groupMode) === 'mention_only'
    // Only a mention of this bot counts: an unresolved bot id proves nothing about who was @-ed, and
    // an app that was also granted group read can carry @s of other people, so this never guesses.
    const mentionedBot = Boolean(
      app.botOpenId && event.mentions.some((m) => m.openId === app.botOpenId)
    )
    // Without the group-read scope Feishu only pushes @-mentions, so any other group traffic that
    // reaches us anyway is not this mode's to answer.
    if (event.chatType === 'group' && mentionOnly && !mentionedBot) {
      return
    }
    this.deps.stateStore.recordSeenPerson(app.appId, event.senderOpenId, '', this.now())
    const text = extractLarkMessageText(event.msgType, event.content, event.mentions, app.botOpenId)
    const role = localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, event.senderOpenId)

    if (event.chatType === 'p2p') {
      if (text !== null && (await this.tryManualOwnerPairing(app, event, text))) {
        return
      }
      await this.routeTopLevel(app, bot, event, text, role, false)
      return
    }
    const thread = this.deps.stateStore.findThread(app.appId, {
      threadId: event.threadId,
      rootMessageId: event.rootId
    })
    if (!thread) {
      if (!mentionedBot) {
        return
      }
      await this.routeTopLevel(app, bot, event, text, role, true)
      return
    }
    const ctxKey = `${app.appId}:${thread.threadId}`
    if (!role) {
      if (mentionedBot) {
        await this.maybeSendUnauthorizedNotice(app, bot, event)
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
    const attachments = listLarkMessageAttachments(event.msgType, event.content)
    const hasDownloadable = attachments.some((a) => a.kind !== 'unsupported')
    if (text === null && !hasDownloadable) {
      if (attachments.length > 0) {
        await this.deps.sendNote?.(app, event, UNSUPPORTED_ATTACHMENT_NOTICE)
      }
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
    const prompt = this.pendingPrompts.get(mapKey)
    const optionId = asLarkString(event.actionValue.optionId)
    if (!prompt || !optionId) {
      return staleCardResponse(prompt?.title ?? bot.name, 'This prompt has already been resolved.')
    }
    const settled = await this.deps.onPromptAnswer?.(prompt, optionId, event.operatorOpenId)
    if (settled) {
      this.pendingPrompts.delete(mapKey)
      return toast('success', 'Response sent.')
    }
    return this.pendingPrompts.has(mapKey)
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
    isGroup: boolean
  ): Promise<void> {
    if (!role) {
      await this.maybeSendUnauthorizedNotice(app, bot, event)
      return
    }
    const attachments = listLarkMessageAttachments(event.msgType, event.content)
    if (text === null && !attachments.some((a) => a.kind !== 'unsupported')) {
      if (attachments.length > 0) {
        await this.deps.sendNote?.(app, event, UNSUPPORTED_ATTACHMENT_NOTICE)
      }
      return
    }
    await this.deps.onAuthorizedMessage({
      app,
      bot,
      event,
      text: text ?? '',
      role,
      isGroup,
      teammateContext: []
    })
  }

  private async maybeSendUnauthorizedNotice(
    app: LarkAppCredential,
    bot: Bot,
    event: LarkInboundMessageEvent
  ): Promise<void> {
    const key = `${app.appId}:${event.chatId}:${event.senderOpenId}:unauthorized`
    const now = this.now()
    for (const [k, sentAt] of this.noticeCooldown) {
      if (now - sentAt >= NOTICE_COOLDOWN_MS) {
        this.noticeCooldown.delete(k)
      }
    }
    const lastSent = this.noticeCooldown.get(key)
    if (lastSent !== undefined && now - lastSent < NOTICE_COOLDOWN_MS) {
      return
    }
    this.noticeCooldown.set(key, now)
    await this.deps.sendNotice(app, event, `Only the owner or invited people can ask ${bot.name}.`)
  }
}
