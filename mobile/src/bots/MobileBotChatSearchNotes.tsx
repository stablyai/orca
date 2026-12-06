// The lines under the phone's Chats search: nothing matched, the search failed, or more matched than shown.
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Text } from '../ui/components/Text'
import { View } from '../ui/primitives'
import {
  botChatMoreMatchesNote,
  type BotChatListView
} from '../../../src/shared/bots/bot-chat-tree-view'
import { MobileBotTextButton } from './MobileBotTextButton'

export function MobileBotChatSearchNotes({
  view,
  retry
}: {
  view: BotChatListView
  retry: (() => void) | undefined
}) {
  const t = useMobileTranslation()
  return (
    <>
      {view.noMatch ? (
        <Text variant="caption" tone="muted" className="px-4 pt-2">
          {t('bots.chats.noMatch', 'No chats or workers match.')}
        </Text>
      ) : null}
      {view.searchFailed && retry ? (
        <View className="flex-row flex-wrap items-center gap-1 px-4 pt-2">
          <Text variant="caption" tone="muted">
            {t('bots.chats.searchFailed', "Couldn't search this bot's chats.")}
          </Text>
          <MobileBotTextButton label={t('bots.chats.searchRetry', 'Try again')} onPress={retry} />
        </View>
      ) : null}
      {view.moreMatches > 0 ? (
        <Text variant="caption" tone="muted" className="px-4 pt-2">
          {botChatMoreMatchesNote(t, view.moreMatches)}
        </Text>
      ) : null}
    </>
  )
}
