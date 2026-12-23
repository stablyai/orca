// The bot asked you something: the question in full, its picture, and Answer, which opens the item.
import { useContext } from 'react'
import { View } from 'react-native'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/bot-item-note'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileBotItemImageThumb } from '../../../../bots/items/MobileBotItemImageThumb'
import { CHAT_CARD_INSET } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard } from '../kit/MobileNativeChatCard'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { botItemsCardFrom, type BotItemsCardRow } from './mobile-native-chat-bot-items-card'

const PICTURE = 132

export function MobileNativeChatBotItemAskRow({
  row,
  note,
  rowId,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  note: BotItemNoteView
  rowId: string
  fontScale: number
  /** Opens the item on its page; null where nothing can. */
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const images = row.askPreview?.images?.length ? row.askPreview.images : null
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  const answer = open ? () => open(row.item.uid) : null
  // Only a question another of the bot's chats asked says where it is from.
  const { chat } = botItemsCardFrom(row, note, t)
  return (
    <MobileNativeChatCard
      id={row.key}
      title={row.askPreview?.question || row.item.title}
      question
      text={chat ? t('chat.question.fromChat', 'From {{chat}}', { chat: chat.name }) : null}
      later={{ label: t('chat.question.saved', 'Question saved in Items') }}
      onOpen={answer ?? undefined}
      onOpenHint={t('bots.items.chat.opensInItems', 'Opens in Items')}
      actions={[answer && { label: t('chat.question.answer', 'Answer'), onPress: answer }]}
      fontScale={fontScale}
      testID="bot-item-chat-ask-row"
    >
      {images ? (
        <View style={styles.picture}>
          <MobileBotItemImageThumb
            images={images}
            source={imageSource ?? null}
            size={PICTURE}
            wide
            visible={visible}
          />
        </View>
      ) : null}
    </MobileNativeChatCard>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  picture: { marginTop: spacing.md, marginHorizontal: CHAT_CARD_INSET }
}))
