import type { BotDeepLinkOutcome } from '../../shared/bot-deep-link'
import type { BotItemNotificationTarget } from '../../shared/bots/bot-notification-pane-keys'

export type BotLinkEventApi = {
  /** Main holds a bot link until the window asks for its outcome. */
  onBotLinkPending: (callback: () => void) => () => void
  consumePendingBotLink: () => Promise<BotDeepLinkOutcome | null>
  onOpenBotItem: (callback: (target: BotItemNotificationTarget) => void) => () => void
}
