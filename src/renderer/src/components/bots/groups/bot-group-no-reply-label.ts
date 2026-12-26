import type { Translate } from '@/i18n/use-translate'
import type { botGroupSavedTurnNoReplyKind } from '../../../../../shared/bots/groups/bot-group'

export function botGroupNoReplyLabel(
  kind: ReturnType<typeof botGroupSavedTurnNoReplyKind>,
  t: Translate
): string | null {
  return kind === 'stopped'
    ? t('components.native-chat.subagents.stoppedBeforeReply', 'Stopped before replying')
    : kind === 'no-reply'
      ? t('components.native-chat.subagents.noReply', 'Ended without a reply')
      : kind === 'continued'
        ? t('bots.groups.continuedInNextMessage', 'Continued with your next message')
        : null
}
