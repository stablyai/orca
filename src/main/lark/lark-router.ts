// Direct 1:1 appId -> botId router, Who-can-ask authorization, notice cooldowns, and card callbacks.
import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkString } from './lark-http-transport'
import { LarkInboundQueue } from './lark-inbound-queue'
import { prepareLarkMessage } from './lark-media'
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

export class LarkRouter {
  private readonly deps: LarkRouterDeps
  private readonly now: () => number
  private readonly inbound: LarkInboundQueue
  private readonly noticeCooldown = new Map<string, number>()
  private readonly teammateContext = new Map<string, LarkBufferedLine[]>()
  private readonly pairingCodes: LarkPairingCodeBook
  private readonly pendingPrompts = new Map<string, LarkPendingPrompt>()

  constructor(deps: LarkRouterDeps) {
    this.deps = deps
    this.inbound = new LarkInboundQueue(deps.stateStore)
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

  cancelInbound(appId: string): void {
    this.inbound.clear(appId)
  }

  clearAppMemory(appId: string): void {
    this.cancelInbound(appId)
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
    const isGroup = event.chatType === 'group'
    if (!isGroup && event.chatType !== 'p2p') {
      return
    }
    const client = this.deps.getClient(app.appId)
    const admitted = this.resolveSenderRole(app, bot, event.senderOpenId)
    const mentionsBot = (id?: string) => !!id && event.mentions.some((m) => m.openId === id)
    const canOpenThread = isGroup && !!admitted && mentionsBot(app.botOpenId)
    await this.inbound.enqueue(event, canOpenThread, async (signal) => {
      const current = this.deps.getApp(app.appId)
      const activeBot = this.deps.getBot(bot.id)
      if (
        current?.botId !== bot.id ||
        !activeBot ||
        activeBot.paused ||
        this.deps.getClient(app.appId) !== client
      ) {
        return
      }
      this.deps.stateStore.recordSeenPerson(app.appId, event.senderOpenId, '', this.now())
      const text = extractLarkMessageText(
        event.msgType,
        event.content,
        event.mentions,
        current.botOpenId
      )
      if (!isGroup && text !== null && (await this.tryManualOwnerPairing(current, event, text))) {
        return
      }
      const thread = this.inbound.findThread(event)
      const mentioned = mentionsBot(current.botOpenId)
      if (isGroup && !thread && !mentioned) {
        return
      }
      const ctxKey = thread && `${app.appId}:${thread.threadId}`
      const role = admitted && this.resolveSenderRole(current, activeBot, event.senderOpenId)
      if (admitted && !role) {
        return
      }
      if (!role) {
        if (!isGroup || mentioned) {
          this.notice(
            current,
            event,
            'unauthorized',
            `Only the owner or invited people can ask ${activeBot.name}.`
          )
        } else if (ctxKey && text) {
          const list = this.teammateContext.get(ctxKey) ?? []
          list.push({ userId: event.senderOpenId, text })
          this.teammateContext.set(ctxKey, list.slice(-MAX_TEAMMATE_CONTEXT_LINES))
        }
        return
      }
      const authorized = (sender: string) => {
        const active = this.deps.getApp(app.appId)
        const latest = this.deps.getBot(bot.id)
        return Boolean(
          !signal.aborted &&
          active?.botId === bot.id &&
          latest &&
          !latest.paused &&
          this.deps.getClient(app.appId) === client &&
          this.resolveSenderRole(active, latest, sender)
        )
      }
      const message = await prepareLarkMessage({
        event,
        text,
        client,
        signal,
        authorized,
        ensureChat: this.deps.ensureChat,
        parentId: thread ? undefined : event.parentId,
        notify: (notice, cooldown) => this.notice(current, event, 'unsupported', notice, cooldown)
      })
      if (!message || !authorized(event.senderOpenId)) {
        return
      }
      const teammateContext = (ctxKey && this.teammateContext.get(ctxKey)) || []
      if (ctxKey) {
        this.teammateContext.delete(ctxKey)
      }
      let restore = true
      try {
        const result = await this.deps.onAuthorizedMessage({
          app: current,
          bot: activeBot,
          event,
          ...message,
          role,
          isGroup,
          existingThreadId: thread?.threadId,
          existingRootMessageId: thread?.rootMessageId,
          teammateContext,
          signal
        })
        restore = result === 'refused'
      } finally {
        if (restore && ctxKey && teammateContext.length && !signal.aborted) {
          this.teammateContext.set(ctxKey, teammateContext)
        }
      }
    })
  }

  async handleCardAction(event: LarkCardActionEvent): Promise<LarkCardActionResponse> {
    const app = this.deps.getApp(event.appId)
    const bot = app ? this.deps.getBot(app.botId) : null
    if (!app || !bot) {
      return toast('warning', 'This bot is no longer connected.')
    }
    const action = asLarkString(event.actionValue.action)
    const role = this.resolveSenderRole(app, bot, event.operatorOpenId)
    if (action === 'stop') {
      if (!role) {
        return toast('warning', `Only authorized members can stop ${bot.name}.`)
      }
      const externalId = asLarkString(event.actionValue.externalId)
      const parsed = externalId ? parseLarkConversationExternalId(externalId) : null
      if (!externalId || !parsed || parsed.appId !== app.appId) {
        return toast('warning', 'This stop button does not belong to this bot.')
      }
      const cancelled = this.inbound.cancel(app.appId, parsed.containerId)
      const stopped = await this.deps
        .onStopRequested?.(app.appId, externalId)
        .catch((error: unknown) => {
          if (
            cancelled &&
            error instanceof Error &&
            error.message === 'external_conversation_not_found'
          ) {
            return false
          }
          throw error
        })
      return stopped || cancelled
        ? toast('info', 'Stopping…')
        : toast('info', 'No active turn to stop.')
    }
    if (action !== 'answer') {
      return toast('info', 'Action received.')
    }
    const prompt = this.pendingPrompts.get(`${event.appId}:${event.openMessageId}`)
    const optionId = asLarkString(event.actionValue.optionId)
    if (!prompt || !optionId) {
      return toast('info', 'This prompt has already been resolved.')
    }
    if (prompt.ownerOnly && role !== 'owner') {
      return toast('warning', 'Only the owner can approve this.')
    }
    if (!role) {
      return toast('warning', `Only authorized members can answer ${bot.name}.`)
    }
    const settled = await this.deps.onPromptAnswer?.(prompt, optionId, event.operatorOpenId)
    if (settled) {
      this.pendingPrompts.delete(`${event.appId}:${event.openMessageId}`)
      return toast('success', 'Response sent.')
    }
    return toast('info', 'This prompt is no longer pending.')
  }

  private resolveSenderRole(
    app: LarkAppCredential,
    bot: Bot,
    openId: string
  ): 'owner' | 'member' | null {
    return localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, openId)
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

  private notice(
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    kind: 'unauthorized' | 'unsupported',
    text: string,
    cooldown = true
  ): void {
    if (cooldown) {
      const key = `${app.appId}:${event.chatId}:${event.senderOpenId}:${kind}:${text}`
      const now = this.now()
      for (const [k, sentAt] of this.noticeCooldown) {
        if (now - sentAt >= NOTICE_COOLDOWN_MS) {
          this.noticeCooldown.delete(k)
        }
      }
      if (this.noticeCooldown.has(key)) {
        return
      }
      this.noticeCooldown.set(key, now)
    }
    void this.deps.sendNotice(app, event, text, kind).catch(() => undefined)
  }
}
