import type { BotDeepLinkOutcome } from '../../shared/bot-deep-link'
import type { BotItemNoticeTarget } from '../../shared/bots/bot-item-notice-target'

/** A bot link main holds for the window until it asks; the outcome says where it led. */
export type BotLinkEventApi = {
  onBotLinkPending: (callback: () => void) => () => void
  consumePendingBotLink: () => Promise<BotDeepLinkOutcome | null>
  /** A bot item ask's banner was clicked. */
  onOpenBotItemNotice: (callback: (target: BotItemNoticeTarget) => void) => () => void
}
