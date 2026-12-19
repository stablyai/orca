// A known bot's request as Orca last read it, in the owner's language, for its own row and its turn's
// handoff tracker alike.
import { translate } from '@/i18n/i18n'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import type {
  BotRequestCard,
  BotRequestCardReading
} from '../../../../shared/bots/bot-request-card'
import {
  BOT_REQUEST_CARD_COPY,
  botRequestCardView,
  type BotRequestCardDot,
  type BotRequestCardSay,
  type BotRequestCardView
} from '../../../../shared/bots/bot-request-card-view'
import type { BotCardCopyValues } from '../../../../shared/native-chat/bot-cards/bot-card-copy'
import { sentRequestCopy } from './messages/events/NativeChatSentSessionRequest'
import type { NativeChatEventBadge } from './messages/events/NativeChatEventRow'
import { useBotRequestReading } from './bot-request-reading'

const COPY = BOT_REQUEST_CARD_COPY
const PIECES: Record<keyof typeof COPY, (values?: BotCardCopyValues) => string> = {
  notSentTo: () => translate('components.native-chat.botRequest.notSentTo', COPY.notSentTo),
  ...sentRequestCopy,
  paused: (values) => translate('components.native-chat.botRequest.paused', COPY.paused, values),
  botsOff: () => translate('components.native-chat.botRequest.botsOff', COPY.botsOff),
  couldNotTake: (values) =>
    translate('components.native-chat.botRequest.couldNotTake', COPY.couldNotTake, values)
}
const say: BotRequestCardSay = (id, values) => PIECES[id](values)

/** In a tracker every request was sent, so its mark says how each stands, an answer included. */
export const TRACKED_BADGE: Record<BotRequestCardDot, NativeChatEventBadge> = {
  working: 'running',
  permission: 'needs-input',
  interrupted: 'failed',
  done: 'done'
}

/** The mark of a tracked request in words, as screen readers hear no mark. */
export function trackedRequestState(dot: BotRequestCardDot, bot: string): string {
  switch (dot) {
    case 'working':
      return translate('components.native-chat.botHandoffs.working', '{{bot}} is working', { bot })
    case 'permission':
      return translate(
        'components.native-chat.botHandoffs.permission',
        '{{bot}} needs permission',
        { bot }
      )
    case 'interrupted':
      return translate('components.native-chat.botHandoffs.interrupted', '{{bot}} didn’t finish', {
        bot
      })
    case 'done':
      return translate('components.native-chat.botHandoffs.done', '{{bot}} is done', { bot })
  }
}

export function useBotRequestView(
  bot: Bot,
  card: BotRequestCard,
  sentAt: number | null
): { reading: BotRequestCardReading; view: BotRequestCardView } {
  const status = useWorktreeActivityStatus(folderWorkspaceKey(bot.folderWorkspaceId))
  const reading = useBotRequestReading(bot, card.messageId, status, sentAt)
  return { reading, view: botRequestCardView(card, reading, status, say) }
}
