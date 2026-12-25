import type { Bot } from '../../../shared/bot-types'

export type BotHomePlaceHost = {
  /** Call before a chat is closed for its replacement; the returned call shows the replacement on
   *  the devices and split groups that showed it. */
  holdTabPlace?: (sessionId: string) => (nextSessionId: string) => void
}

/** Where a retiring Home is shown, kept for the Home that takes over. */
export type BotHomePlace = {
  hold: (replacedSessionId: string) => void
  /** Lists the Home, then shows it where the held one was. Repeating it after a failure is safe. */
  show: (bot: Bot, sessionId: string) => Promise<string>
}

export function botHomePlace(
  host: BotHomePlaceHost,
  list: (bot: Bot, sessionId: string) => Promise<unknown>
): BotHomePlace {
  let take: ((nextSessionId: string) => void) | undefined
  return {
    hold: (replacedSessionId) => {
      take = host.holdTabPlace?.(replacedSessionId)
    },
    show: async (bot, sessionId) => {
      await list(bot, sessionId)
      take?.(sessionId)
      return sessionId
    }
  }
}
