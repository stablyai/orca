import {
  parseBotAccessRequestDeepLink,
  parseBotDeepLink,
  type BotDeepLink
} from '../../../../src/shared/bot-deep-link'

/** A bot link the phone opens: a bot's chat, or the owner's "Review in Orca" on a request for access. */
// Without `sessionId` (a plain thread link) it opens the conversation's own chat, or else the bot.
export type BotSessionLinkTarget = BotDeepLink & {
  kind: 'session'
  conversation: NonNullable<BotDeepLink['conversation']>
  /** The computer the person picked for a thread link; set on the phone, never read from the URL. */
  hostKey?: string
}

export type BotLinkTarget =
  | BotSessionLinkTarget
  // `conversation`: a thread link no single computer could open; picking a computer looks it up there.
  // `botItem`: a piece of the bot's tracked work, opened on its page in the bot's panel.
  | {
      kind: 'bot'
      botId: string
      conversation?: BotSessionLinkTarget['conversation']
      botItem?: number
      newSideChat?: true
    }
  | { kind: 'access-request'; token: string }

export function parseBotLinkTarget(url: string): BotLinkTarget | null {
  const bot = parseBotDeepLink(url)
  if (bot?.botItem !== undefined) {
    return { kind: 'bot', botId: bot.botId, botItem: bot.botItem }
  }
  if (bot?.newSideChat) {
    return { kind: 'bot', botId: bot.botId, newSideChat: true }
  }
  if (bot) {
    return bot.conversation
      ? { ...bot, kind: 'session', conversation: bot.conversation }
      : { kind: 'bot', botId: bot.botId }
  }
  const request = parseBotAccessRequestDeepLink(url)
  return request ? { kind: 'access-request', token: request.token } : null
}

/** Keeps the link's destination modifier (tracked item or new side chat) on the resolved/picked opening. */
export function withBotLinkDestination<O extends object>(
  target: BotLinkTarget,
  opening: O
): O & { botItem?: number; newSideChat?: true } {
  if (target.kind === 'bot' && target.botItem !== undefined) {
    return { ...opening, botItem: target.botItem }
  }
  if (target.kind === 'bot' && target.newSideChat) {
    return { ...opening, newSideChat: true }
  }
  return opening
}
