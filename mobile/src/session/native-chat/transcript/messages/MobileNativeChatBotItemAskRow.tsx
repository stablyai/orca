// The bot asked you about an item: its state, the title, two lines of the question and Reply, which opens
// the item and its reply box. The whole question lives in the item; one that moved on has no Reply.
import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/bot-item-note'
import { botItemStatusName } from '../../../../../../src/shared/bots/bot-item-status-name'
import { MobileBotItemImageThumb } from '../../../../bots/items/MobileBotItemImageThumb'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatBotItemStateLine } from './MobileNativeChatBotItemStateLine'
import {
  botItemsCardRowLabel,
  botItemsCardState,
  type BotItemsCardRow
} from './mobile-native-chat-bot-items-card'
import {
  BOT_ITEMS_CARD_GLYPH,
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'

export function MobileNativeChatBotItemAskRow({
  row,
  first,
  note,
  rowId,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  first: boolean
  note: BotItemNoteView
  rowId: string
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const type = botItemsCardType(fontScale)
  const preview = row.askPreview
  const images = preview?.images?.length ? preview.images : null
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  const waits = row.item.status === 'needs_you'
  // Said only when it adds something: whose item, which chat asked, or that it moved on.
  const state = botItemsCardState(row, note, t)
  const saysMore = state.text !== botItemStatusName('needs_you', t)
  const question =
    preview?.question || (images ? t('chat.nativeChatProse.attachedImage', 'Attached image') : '')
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
        {waits ? (
          <MobileBotItemStatusIcon status="needs_you" />
        ) : (
          <MobileBotItemStatusIcon status={row.item.status} size={BOT_ITEMS_CARD_GLYPH} />
        )}
      </View>
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, type.title]}>
          {row.item.title}
        </Text>
        {saysMore ? <MobileNativeChatBotItemStateLine state={state} fontScale={fontScale} /> : null}
        {question ? (
          <Text numberOfLines={open ? 2 : undefined} style={[styles.sub, type.sub]}>
            {question}
          </Text>
        ) : null}
      </View>
      {images ? (
        <MobileBotItemImageThumb
          images={images}
          source={imageSource ?? null}
          size={44}
          visible={visible}
        />
      ) : null}
      {onPress && waits ? (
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
