import type { Translate } from '@/i18n/use-translate'
import type { BotGroupSavedTurnNoReplyKind } from '../../../../shared/bots/bot-group-turn-end'

/** What a room turn says when it ended with nothing to show. */
export function botGroupNoReplyLabel(kind: BotGroupSavedTurnNoReplyKind, t: Translate): string {
  switch (kind) {
    case 'stopped':
      return t('components.native-chat.subagents.stoppedBeforeReply', 'Stopped before replying')
    case 'no-reply':
      return t('components.native-chat.subagents.noReply', 'Ended without a reply')
    case 'continued':
      return t('bots.groups.continuedInNextMessage', 'Continued with your next message')
  }
}
