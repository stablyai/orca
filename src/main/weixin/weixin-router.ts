// Decides which Weixin messages may wake a bot: confirmed owner, direct message, and anything the
// turn can read — text, a voice transcript, or attachments saved into the chat's store.
import type { Bot } from '../../shared/bot-types'
import {
  weixinConversationExternalId,
  weixinMessageDedupKey,
  weixinMessageText,
  type WeixinIgnoreReason,
  type WeixinRouteDecision
} from './weixin-addressing'
import {
  WEIXIN_MESSAGE_TYPE_BOT,
  WEIXIN_MESSAGE_TYPE_USER,
  type WeixinMessage
} from './weixin-api-types'
import type { WeixinAccountCredential } from './weixin-credential-store'
import { scanWeixinMedia } from './weixin-inbound-items'
import { prepareWeixinMedia, weixinPrompt, type WeixinMediaDeps } from './weixin-media'
import type { WeixinStateStore } from './weixin-state-store'

export type WeixinRouterDeps = {
  stateStore: WeixinStateStore
  getAccount: (ilinkBotId: string) => WeixinAccountCredential | null
  getBot: (botId: string) => Bot | null
  /** Where attachments come from; the official CDN unless a deployment names its own. */
  media?: WeixinMediaDeps
  now?: () => number
}

export class WeixinRouter {
  private readonly ignored: { at: string; ilinkBotId: string; reason: WeixinIgnoreReason }[] = []

  constructor(private readonly deps: WeixinRouterDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** The last refused messages for one account, for diagnostics; counts only, never text. */
  recentIgnores(ilinkBotId: string): readonly {
    at: string
    ilinkBotId: string
    reason: WeixinIgnoreReason
  }[] {
    return this.ignored.filter((entry) => entry.ilinkBotId === ilinkBotId)
  }

  private ignore(
    ilinkBotId: string,
    reason: WeixinIgnoreReason
  ): { kind: 'ignore'; reason: WeixinIgnoreReason } {
    this.ignored.push({ at: new Date(this.now()).toISOString(), ilinkBotId, reason })
    if (this.ignored.length > 20) {
      this.ignored.splice(0, this.ignored.length - 20)
    }
    return { kind: 'ignore', reason }
  }

  async route(
    account: WeixinAccountCredential,
    message: WeixinMessage
  ): Promise<WeixinRouteDecision> {
    const ilinkBotId = account.ilinkBotId
    const dedupKey = weixinMessageDedupKey(message)
    if (!dedupKey) {
      // Neither a message id nor a client id: there is nothing stable to claim it by.
      return this.ignore(ilinkBotId, 'no_message_id')
    }
    // Claimed before any branch, so a replayed poll never re-notices or double-wakes.
    if (!(await this.deps.stateStore.claimMessage(ilinkBotId, dedupKey, this.now()))) {
      return this.ignore(ilinkBotId, 'duplicate')
    }
    if (message.message_type === WEIXIN_MESSAGE_TYPE_BOT) {
      return this.ignore(ilinkBotId, 'from_bot')
    }
    if (message.message_type !== undefined && message.message_type !== WEIXIN_MESSAGE_TYPE_USER) {
      return this.ignore(ilinkBotId, 'from_bot')
    }
    // Groups are refused outright: the protocol documents no reliable group mention/reply target.
    if (message.group_id) {
      return this.ignore(ilinkBotId, 'group_message')
    }
    const senderId = message.from_user_id?.trim()
    if (!senderId) {
      return this.ignore(ilinkBotId, 'not_owner')
    }
    const text = weixinMessageText(message)
    const media = scanWeixinMedia(message)
    if (!text && !media.items.length && !media.rejected) {
      return this.ignore(ilinkBotId, 'no_text')
    }
    const ownerUserId = account.ownerUserId?.trim()
    if (!ownerUserId) {
      // Never claim the first sender: only a local confirmation makes someone the owner.
      if (!this.deps.stateStore.getPendingOwner(ilinkBotId)) {
        await this.deps.stateStore.setPendingOwner(ilinkBotId, {
          userId: senderId,
          at: this.now()
        })
      }
      return this.ignore(ilinkBotId, 'no_owner')
    }
    if (ownerUserId !== senderId) {
      return this.ignore(ilinkBotId, 'not_owner')
    }
    const bot = this.deps.getBot(account.botId)
    if (!bot) {
      return this.ignore(ilinkBotId, 'no_account')
    }
    const contextToken = message.context_token?.trim()
    if (!contextToken) {
      // Without a context token this message can never be answered in place.
      return this.ignore(ilinkBotId, 'no_context')
    }
    const externalId = weixinConversationExternalId({ ilinkBotId, userId: senderId })
    // Only after the sender is known to be the owner, so a stranger's file is never fetched.
    const prepared = await prepareWeixinMedia(message, {
      ...this.deps.media,
      conversation: externalId
    })
    const prompt = weixinPrompt(text, prepared)
    if (!prompt) {
      return this.ignore(ilinkBotId, 'no_text')
    }
    await this.deps.stateStore.bindReply(ilinkBotId, {
      externalId,
      messageKey: dedupKey,
      userId: senderId,
      contextToken,
      boundAt: this.now(),
      messageId: message.message_id ?? 0
    })
    return {
      kind: 'message',
      bot,
      account,
      message,
      externalId,
      messageKey: dedupKey,
      text: prompt,
      senderId,
      role: 'owner',
      contextToken
    }
  }

  /** A failed dispatch gives its claim back, so the same message can wake the bot once more. */
  async release(ilinkBotId: string, message: WeixinMessage): Promise<void> {
    const key = weixinMessageDedupKey(message)
    if (key) {
      await this.deps.stateStore.releaseMessage(ilinkBotId, key)
    }
  }
}
