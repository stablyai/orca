// clientId -> botId router: Who can ask, owner pairing, group @mention gate, text commands, 1/h notices.
import type { Bot } from '../../shared/bot-types'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import { LocalPairingCodeBook } from '../external-conversations/local-connector-pairing-codes'
import type { DingTalkAppCredential } from './dingtalk-credential-store'
import {
  commandText,
  dingtalkConversationExternalId,
  isDingTalkStopCommand,
  parseDingTalkPairingCommand,
  parseDingTalkPromptAnswer,
  type DingTalkConversationTarget,
  type DingTalkInboundMessage
} from './dingtalk-message-text'
import type { DingTalkStateStore } from './dingtalk-state-store'

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const UNSUPPORTED_NOTICE = "Pictures and files can't be read here yet. Send the text instead."
const NO_STAFF_ID_NOTICE = 'This bot only answers people in its own organization.'

export type DingTalkRole = 'owner' | 'member'

export type DingTalkRoutedMessage = {
  app: DingTalkAppCredential
  bot: Bot
  message: DingTalkInboundMessage & { senderStaffId: string; text: string }
  role: DingTalkRole
  target: DingTalkConversationTarget
  externalId: string
}

export type DingTalkPendingPrompt = {
  clientId: string
  externalId: string
  promptId: string
  code: string
  optionIds: string[]
  ownerOnly: boolean
}

export type DingTalkRouterDeps = {
  stateStore: DingTalkStateStore
  getApp: (clientId: string) => DingTalkAppCredential | null
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: DingTalkRoutedMessage) => Promise<void>
  sendNotice: (
    app: DingTalkAppCredential,
    message: DingTalkInboundMessage,
    text: string
  ) => Promise<void>
  onOwnerPaired?: (app: DingTalkAppCredential, message: DingTalkInboundMessage) => Promise<void>
  onStopRequested?: (clientId: string, externalId: string) => Promise<boolean>
  onPromptAnswer?: (prompt: DingTalkPendingPrompt, optionId: string) => Promise<boolean>
  now?: () => number
}

export class DingTalkRouter {
  private readonly deps: DingTalkRouterDeps
  private readonly now: () => number
  private readonly pairingCodes: LocalPairingCodeBook
  private readonly noticeCooldown = new Map<string, number>()
  private readonly prompts = new Map<string, DingTalkPendingPrompt>()

  constructor(deps: DingTalkRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new LocalPairingCodeBook(this.now, parseDingTalkPairingCommand)
  }

  ensurePairingCode(clientId: string): string | undefined {
    return this.pairingCodes.ensure(clientId)
  }

  clearPairingCode(clientId: string): void {
    this.pairingCodes.clear(clientId)
  }

  registerPrompt(prompt: DingTalkPendingPrompt): void {
    this.prompts.set(prompt.externalId, prompt)
  }

  clearPrompt(externalId: string, promptId?: string): void {
    const pending = this.prompts.get(externalId)
    if (pending && (promptId === undefined || pending.promptId === promptId)) {
      this.prompts.delete(externalId)
    }
  }

  pendingPrompt(externalId: string): DingTalkPendingPrompt | undefined {
    return this.prompts.get(externalId)
  }

  clearAppMemory(clientId: string): void {
    this.pairingCodes.clear(clientId)
    for (const key of this.noticeCooldown.keys()) {
      if (key.startsWith(`${clientId}:`)) {
        this.noticeCooldown.delete(key)
      }
    }
    for (const [key, prompt] of this.prompts) {
      if (prompt.clientId === clientId) {
        this.prompts.delete(key)
      }
    }
  }

  async handleMessage(message: DingTalkInboundMessage): Promise<void> {
    const app = this.deps.getApp(message.clientId)
    const bot = app ? this.deps.getBot(app.botId) : null
    // The robot's own messages carry its chatbotUserId as the sender.
    if (
      !app ||
      !bot ||
      bot.paused ||
      (message.chatbotUserId && message.senderId === message.chatbotUserId)
    ) {
      return
    }
    if (message.conversationType === 'group' && !message.mentionedBot) {
      return
    }
    const staffId = message.senderStaffId
    if (!staffId) {
      await this.maybeNotice(
        app,
        message,
        message.senderId ?? 'unknown',
        'no_staff',
        NO_STAFF_ID_NOTICE
      )
      return
    }
    this.deps.stateStore.recordSeenPerson(app.clientId, staffId, message.senderNick, this.now())
    const text = message.text
    if (
      message.conversationType === 'dm' &&
      text !== null &&
      (await this.tryPairing(app, message, staffId, text))
    ) {
      return
    }
    const role = localSenderRole(bot, 'dingtalk', app.clientId, app.ownerStaffId, staffId)
    if (!role) {
      await this.maybeNotice(
        app,
        message,
        staffId,
        'unauthorized',
        `Only the owner or invited people can ask ${bot.name}.`
      )
      return
    }
    if (text === null || text === '') {
      if (text === null) {
        await this.maybeNotice(app, message, staffId, 'unsupported', UNSUPPORTED_NOTICE)
      }
      return
    }
    const target: DingTalkConversationTarget =
      message.conversationType === 'dm'
        ? { clientId: app.clientId, kind: 'dm', staffId }
        : { clientId: app.clientId, kind: 'group', openConversationId: message.openConversationId }
    const externalId = dingtalkConversationExternalId(target)
    const command = commandText(text)
    if (isDingTalkStopCommand(command)) {
      await this.deps.onStopRequested?.(app.clientId, externalId)
      return
    }
    const answer = parseDingTalkPromptAnswer(command)
    const prompt = this.prompts.get(externalId)
    if (answer && prompt && answer.code === prompt.code) {
      const optionId = prompt.optionIds[answer.index - 1]
      if (!optionId) {
        return
      }
      if (prompt.ownerOnly && role !== 'owner') {
        await this.deps.sendNotice(app, message, 'Only the owner can approve this.')
        return
      }
      if (await this.deps.onPromptAnswer?.(prompt, optionId)) {
        this.clearPrompt(externalId, prompt.promptId)
      }
      return
    }
    await this.deps.onAuthorizedMessage({
      app,
      bot,
      message: { ...message, senderStaffId: staffId, text },
      role,
      target,
      externalId
    })
  }

  private async tryPairing(
    app: DingTalkAppCredential,
    message: DingTalkInboundMessage,
    staffId: string,
    text: string
  ): Promise<boolean> {
    if (!this.pairingCodes.consumeMatch(app.clientId, staffId, text, Boolean(app.ownerStaffId))) {
      return false
    }
    await this.deps.onOwnerPaired?.(app, { ...message, senderStaffId: staffId })
    return true
  }

  private async maybeNotice(
    app: DingTalkAppCredential,
    message: DingTalkInboundMessage,
    senderKey: string,
    kind: string,
    text: string
  ): Promise<void> {
    const key = `${app.clientId}:${message.openConversationId}:${senderKey}:${kind}`
    const now = this.now()
    for (const [k, at] of this.noticeCooldown) {
      if (now - at >= NOTICE_COOLDOWN_MS) {
        this.noticeCooldown.delete(k)
      }
    }
    if (this.noticeCooldown.has(key)) {
      return
    }
    this.noticeCooldown.set(key, now)
    await this.deps.sendNotice(app, message, text)
  }
}
