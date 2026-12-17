// Routes one WeChat bot's inbound messages: owner first, members if the bot's record says so,
// nobody else. No pairing flow exists on iLink, so the owner id comes from setup.
import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { Bot } from '../../shared/bot-types'
import type { WechatBotCredential } from './wechat-credential-store'
import type { WechatInboundMessage } from './wechat-poller'

export type WechatRoutedMessage = {
  app: WechatBotCredential
  bot: Bot
  message: WechatInboundMessage
  role: 'owner' | 'member'
}

export type WechatRouterDeps = {
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: WechatRoutedMessage) => Promise<boolean>
  onUnauthorizedSender?: (message: WechatInboundMessage, bot: Bot) => void
}

export class WechatRouter {
  private readonly deps: WechatRouterDeps

  constructor(deps: WechatRouterDeps) {
    this.deps = deps
  }

  async handleMessage(app: WechatBotCredential, message: WechatInboundMessage): Promise<boolean> {
    const bot = this.deps.getBot(app.botId)
    if (!bot || bot.paused) {
      return false
    }
    // Revoked at admission: the bot record no longer lists this account, so its credential is
    // stale even while its poller still runs; refuse instead of answering an unlinked account.
    if (!(bot.wechatBots ?? []).some((wx) => wx.wechatBotId === app.wechatBotId)) {
      return false
    }
    // v1 answers the owner's DM only; a group_id means the message came from a group chat.
    const role = localSenderRole(
      bot,
      'wechat',
      app.wechatBotId,
      app.ownerUserId,
      message.fromUserId
    )
    if (!role) {
      this.deps.onUnauthorizedSender?.(message, bot)
      return false
    }
    return this.deps.onAuthorizedMessage({ app, bot, message, role })
  }
}
