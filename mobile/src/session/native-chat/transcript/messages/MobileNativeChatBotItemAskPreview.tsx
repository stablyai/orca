// Compact question text + optional first-image thumbnail shown under a single-item bot ask line in chat.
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
import { scaledType } from './mobile-native-chat-message-styles'

const LINE_SIZE = 13

export function MobileNativeChatBotItemAskPreview({
  item,
  preview,
  rowId,
  fontScale,
  open
}: {
  item: BotItemNoteItem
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
        {questionText ? (
          <Text
            style={[styles.question, scaledType(LINE_SIZE, fontScale, 5)]}
            numberOfLines={2}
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
  const label = [item.title, questionText].filter(Boolean).join(': ')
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
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  textColumn: { flex: 1, minWidth: 0 },
  question: { color: colors.textPrimary }
}))
