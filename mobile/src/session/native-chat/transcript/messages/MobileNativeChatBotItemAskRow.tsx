// The bot asked you about an item: the orange dot, the title, two lines of the question and Reply, which
// opens the item and its reply box. The whole question lives in the item.
import { Pressable, Text, View } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { botItemsCardRowLabel, type BotItemsCardRow } from './mobile-native-chat-bot-items-card'
import {
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'

export function MobileNativeChatBotItemAskRow({
  row,
  first,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  first: boolean
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const type = botItemsCardType(fontScale)
  const preview = row.askPreview
  const question =
    preview?.question ||
    (preview?.images?.length ? t('chat.nativeChatProse.attachedImage', 'Attached image') : '')
  const onPress = open ? () => open(row.item.uid) : undefined
  return (
    <Pressable
      testID="bot-item-chat-ask-row"
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={[botItemsCardRowLabel(row, t), preview?.question ? null : question]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={onPress ? t('bots.items.chat.opensInItems', 'Opens in Items') : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.item, styles.ask, pressed && onPress && pressedStyle]}
    >
      {first ? null : <View style={styles.rule} />}
      <View style={[styles.glyph, { height: type.title.lineHeight }]}>
        <MobileBotItemStatusIcon status="needs_you" />
      </View>
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, type.title]}>
          {row.item.title}
        </Text>
        {question ? (
          <Text numberOfLines={2} style={[styles.sub, type.sub]}>
            {question}
          </Text>
        ) : null}
      </View>
      {onPress ? (
        <MobilePendingButton
          label={t('bots.items.chat.card.reply', 'Reply')}
          onPress={onPress}
          style={styles.reply}
          labelStyle={styles.replyLabel}
          spinnerColor={colors.textPrimary}
        />
      ) : null}
    </Pressable>
  )
}
