import { botItemStatusName } from '../../../../../../src/shared/bots/bot-item-status-name'
import { useContext } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { BotItemNoteItem } from '../../../../../../src/shared/bots/bot-item-note'
import type { BotItemNoteAskPreview } from '../../../../../../src/shared/bots/bot-item-note-lines'
import { MobileBotItemImageThumb } from '../../../../bots/items/MobileBotItemImageThumb'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { scaledType } from './mobile-native-chat-message-styles'

/** A question's own size, a step over the chat's text. */
export const ASK_TEXT_SIZE = 17

export function MobileNativeChatBotItemAskPreview({
  item,
  showTitle,
  preview,
  rowId,
  fontScale,
  open
}: {
  item: BotItemNoteItem
  showTitle: boolean
  preview: BotItemNoteAskPreview
  rowId: string
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const images = preview.images?.length ? preview.images : null
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  const questionText =
    preview.question || (images ? t('chat.nativeChatProse.attachedImage', 'Attached image') : '')
  const body = (
    <>
      <View style={styles.textColumn}>
        {showTitle ? (
          <View style={styles.context}>
            <MobileBotItemStatusIcon status={item.status} />
            <Text style={[styles.title, scaledType(15, fontScale, 5)]} numberOfLines={1}>
              {item.title}
            </Text>
          </View>
        ) : null}
        {questionText ? (
          <Text
            style={[styles.question, scaledType(ASK_TEXT_SIZE, fontScale, 7)]}
            numberOfLines={open ? 4 : undefined}
            ellipsizeMode="tail"
          >
            {questionText}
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
    </>
  )
  const label = [item.title, botItemStatusName(item.status, t), questionText]
    .filter(Boolean)
    .join(': ')
  return open ? (
    <Pressable
      testID="bot-item-chat-ask-preview"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('bots.items.chat.opensInItems', 'Opens in Items')}
      onPress={() => open(item.uid)}
      style={({ pressed }) => [styles.card, pressed && pressedStyle]}
    >
      {body}
    </Pressable>
  ) : (
    <View
      testID="bot-item-chat-ask-preview"
      accessible
      accessibilityLabel={label}
      style={styles.card}
    >
      {body}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  textColumn: { flex: 1, minWidth: 0, gap: spacing.sm },
  context: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { color: colors.textSecondary, flexShrink: 1 },
  question: { color: colors.chatForegroundStrong }
}))
