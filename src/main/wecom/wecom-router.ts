// Router: one WeCom chat's callback to the bot that answers it, with Who-can-ask enforced first.
// Group callbacks only reach a bot the sender mentioned (the platform's own mention rule), so no
// text is ever scanned for "@name": an @ in someone's words grants nothing.
import { hasWeComMedia } from './wecom-media'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { Bot } from '../../shared/bot-types'
import type { WeComBotCredential } from './wecom-credential-store'
import {
  extractWeComMessageText,
  weComChatType,
  weComConversationExternalId,
  weComConversationIdOf
} from './wecom-message-text'
import { WeComPairingCodeBook } from './wecom-pairing-codes'
import type { WeComInboundBody } from './wecom-ws-types'

const NOTICE_COOLDOWN_MS = 60 * 60 * 1_000
const UNSUPPORTED_MESSAGE_NOTICE = "Attachments can't be read here. Paste the text instead."

export type WeComRoutedMessage = {
  credential: WeComBotCredential
  bot: Bot
  reqId: string
  body: WeComInboundBody
  msgid: string
  externalId: string
  conversationId: string
  senderUserId: string
  senderName?: string
  text: string
  role: 'owner' | 'member'
  isGroup: boolean
}

export type WeComRouterDeps = {
  getCredential: (wecomBotId: string) => WeComBotCredential | null
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: WeComRoutedMessage) => Promise<void>
  /** A plain reply on the callback's own req_id, for notices that never wake a turn. */
  sendNotice: (wecomBotId: string, reqId: string, text: string) => Promise<void>
  onOwnerPaired: (credential: WeComBotCredential, senderUserId: string) => Promise<void>
  now?: () => number
}

export class WeComRouter {
  private readonly deps: WeComRouterDeps
  private readonly now: () => number
  private readonly notices = new Map<string, number>()
  readonly pairingCodes: WeComPairingCodeBook

  constructor(deps: WeComRouterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.pairingCodes = new WeComPairingCodeBook(this.now)
  }

  ensurePairingCode(wecomBotId: string): string | undefined {
    return this.pairingCodes.ensure(wecomBotId)
  }

  getActivePairingCode(wecomBotId: string): string | undefined {
    return this.pairingCodes.getActive(wecomBotId)
  }

  clearBot(wecomBotId: string): void {
    this.pairingCodes.clear(wecomBotId)
    for (const key of this.notices.keys()) {
      if (key.startsWith(`${wecomBotId}\0`)) {
        this.notices.delete(key)
      }
    }
  }

  async handleMessage(input: {
    wecomBotId: string
    reqId: string
    body: WeComInboundBody
  }): Promise<void> {
    const credential = this.deps.getCredential(input.wecomBotId)
    const bot = credential ? this.deps.getBot(credential.botId) : null
    const chatType = weComChatType(input.body)
    const senderUserId = input.body.from?.userid
    const conversationId = weComConversationIdOf(input.body)
    const msgid = input.body.msgid
    if (
      !credential ||
      (input.body.aibotid !== undefined && input.body.aibotid !== input.wecomBotId) ||
      !bot ||
      bot.paused ||
      !chatType ||
      !senderUserId ||
      !conversationId ||
      !msgid
    ) {
      return
    }
    const text = extractWeComMessageText(input.body)
    const isGroup = chatType === 'group'
    // Pairing only happens in a direct chat, and only with the code this host shows in Orca.
    if (!isGroup && input.body.msgtype === 'text' && !input.body.quote && text !== null) {
      const commit = this.pairingCodes.match(
        input.wecomBotId,
        senderUserId,
        text,
        Boolean(credential.ownerWecomUserId)
      )
      if (commit) {
        try {
          await this.deps.onOwnerPaired(credential, senderUserId)
          commit(true)
        } catch (error) {
          commit(false)
          throw error
        }
        return
      }
    }
    const role =
      credential.ownerWecomUserId &&
      localSenderRole(
        bot,
        'wecom',
        credential.wecomBotId,
        credential.ownerWecomUserId,
        senderUserId
      )
    const externalId = weComConversationExternalId(credential.wecomBotId, chatType, conversationId)
    if (!role) {
      // An unconfirmed sender never wakes the bot; the notice is throttled per chat and sender.
      await this.maybeNotice(
        credential.wecomBotId,
        input.reqId,
        `${externalId}\0${senderUserId}`,
        'unauthorized',
        `Only the owner or invited people can ask ${bot.name}.`
      )
      return
    }
    if (text === null && !hasWeComMedia(input.body)) {
      await this.maybeNotice(
        credential.wecomBotId,
        input.reqId,
        `${externalId}\0${senderUserId}`,
        'unsupported',
        UNSUPPORTED_MESSAGE_NOTICE
      )
      return
    }
    await this.deps.onAuthorizedMessage({
      credential,
      bot,
      reqId: input.reqId,
      body: input.body,
      msgid,
      externalId,
      conversationId,
      senderUserId,
      senderName:
        role === 'owner'
          ? credential.ownerName
          : bot.members.find(
              (m) =>
                m.source === 'wecom' &&
                m.workspaceId === credential.wecomBotId &&
                m.id === senderUserId
            )?.name || undefined,
      text: text ?? '[Attachment]',
      role,
      isGroup
    })
  }

  private async maybeNotice(
    wecomBotId: string,
    reqId: string,
    scope: string,
    kind: 'unauthorized' | 'unsupported',
    text: string
  ): Promise<void> {
    const key = `${wecomBotId}\0${scope}\0${kind}`
    const now = this.now()
    for (const [candidate, sentAt] of this.notices) {
      if (now - sentAt >= NOTICE_COOLDOWN_MS) {
        this.notices.delete(candidate)
      }
    }
    const last = this.notices.get(key)
    if (last !== undefined && now - last < NOTICE_COOLDOWN_MS) {
      return
    }
    this.notices.set(key, now)
    try {
      await this.deps.sendNotice(wecomBotId, reqId, text)
    } catch (error) {
      if (this.notices.get(key) === now) {
        this.notices.delete(key)
      }
      throw error
    }
  }
}
