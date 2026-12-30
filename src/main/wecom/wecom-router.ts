// Direct wecomBotId -> botId router: dedupe, owner pairing, who may ask.
import type { Bot } from '#shared/bot-types'
import {
  wecomConversationExternalId,
  type WeComInboundMessage
} from '#shared/connector-bot-wecom-contract'
import { LocalConnectorAdmission, type ChatAuthor } from '../local-connectors/admission'
import type { SenderRole } from '../local-connectors/sender-role'
import type { WeComStateStore } from './wecom-state-store'

const IGNORE: WeComRouteDecision = { kind: 'ignore' }

export type WeComRoutedMessage = {
  kind: 'message'
  bot: Bot
  wecomBotId: string
  message: WeComInboundMessage
  externalId: string
  text: string
  role: SenderRole
  isGroup: boolean
}

export type WeComRouteDecision =
  | { kind: 'ignore' }
  | { kind: 'unsupported' }
  | { kind: 'notice'; text: string; releaseNotice: () => void }
  /** The sender paired as the owner with this message. */
  | { kind: 'paired' }
  | WeComRoutedMessage

export type WeComRouterDeps = {
  stateStore: WeComStateStore
  getBot: (botId: string) => Bot | null
  /** The bot record that links `wecomBotId`, with that link's owner. */
  getLink: (wecomBotId: string) => { bot: Bot; ownerWeComUserId: string | undefined } | null
  /** True when `text` is the live pairing code; makes `userId` the link's owner. */
  pairOwner: (wecomBotId: string, userId: string, text: string) => Promise<boolean>
  now?: () => number
}

export class WeComRouter {
  private readonly admission: LocalConnectorAdmission

  constructor(private readonly deps: WeComRouterDeps) {
    this.admission = new LocalConnectorAdmission('wecom', { now: deps.now })
  }

  clearAccount(wecomBotId: string): void {
    this.admission.clearAccount(wecomBotId)
  }

  async route(wecomBotId: string, message: WeComInboundMessage): Promise<WeComRouteDecision> {
    const now = this.deps.now?.() ?? Date.now()
    // WeCom repeats a callback it heard no reply to; the state store keeps the set across reconnects.
    if (!this.deps.stateStore.markMessageSeen(wecomBotId, message.msgId, now)) {
      return IGNORE
    }
    const linked = this.deps.getLink(wecomBotId)
    const { place } = message
    if (
      !linked ||
      message.fromService ||
      !message.senderId ||
      (place.chatType === 'group' && !place.chatId)
    ) {
      return IGNORE
    }
    this.deps.stateStore.recordPlace(
      wecomBotId,
      wecomConversationExternalId(wecomBotId, place),
      place.chatType,
      place.chatType === 'group' ? place.chatId : place.userId,
      now
    )
    this.deps.stateStore.recordSeenPerson(wecomBotId, message.senderId, now)
    if (message.unsupported) {
      return { kind: 'unsupported' }
    }
    // WeCom delivers a group message only when it @mentions the bot, so its text is read as written.
    const text = message.text
    // Until someone pairs, the bot answers nobody; only its pairing code in a direct message is read.
    if (!linked.ownerWeComUserId) {
      return text &&
        place.chatType === 'single' &&
        (await this.deps.pairOwner(wecomBotId, message.senderId, text))
        ? { kind: 'paired' }
        : IGNORE
    }
    // WeCom only pushes a group message that @mentions the bot, so each one is for it.
    const isGroup = place.chatType === 'group'
    const decision = await this.admission.evaluateThread(linked.bot, linked.ownerWeComUserId, {
      accountId: wecomBotId,
      place: {
        kind: isGroup ? 'group' : 'dm',
        chatId: isGroup ? place.chatId : place.userId,
        externalId: wecomConversationExternalId(wecomBotId, place)
      },
      author: { id: message.senderId } satisfies ChatAuthor,
      text,
      hasContent: text !== null || message.media.length > 0,
      mentioned: isGroup
    })
    if (decision.kind === 'notice') {
      return { kind: 'notice', text: decision.text, releaseNotice: decision.releaseNotice }
    }
    if (decision.kind !== 'admit') {
      return IGNORE
    }
    return {
      kind: 'message',
      bot: linked.bot,
      wecomBotId,
      message,
      externalId: wecomConversationExternalId(wecomBotId, place),
      text: text ?? '',
      role: decision.role,
      isGroup
    }
  }
}
