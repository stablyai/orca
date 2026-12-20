import type { BotDeepLinkOutcome } from '../../shared/bot-deep-link'

/** A bot link main holds for the window until it asks; the outcome says where it led. */
export type BotLinkEventApi = {
  onBotLinkPending: (callback: () => void) => () => void
  consumePendingBotLink: () => Promise<BotDeepLinkOutcome | null>
  /** Where an `orca://bot` link in a chat leads by this computer's records; null when bots are off. */
  resolveBotLink: (url: string) => Promise<BotDeepLinkOutcome | null>
}
