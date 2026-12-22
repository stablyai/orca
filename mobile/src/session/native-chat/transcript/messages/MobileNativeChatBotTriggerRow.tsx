// The line above a turn an item change started, as on the desktop; a tap opens the item where the
// screen can open one.
import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ListTodo } from 'lucide-react-native'
import {
  botItemMailTrigger,
  botItemTriggerCopy
} from '../../../../../../src/shared/bots/bot-item-mail-trigger'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { BotItemOpenContext } from '../../../../bots/bot-item-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import {
  chatRowType,
  scaledTranscriptGlyphSize,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT
} from './mobile-native-chat-message-styles'

export function MobileNativeChatBotTriggerRow({
  message,
  rowId,
  fontScale
}: {
  message: NativeChatMessage
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const trigger = botItemMailTrigger(message)
  if (!trigger) {
    return <View testID={mobileNativeChatRowId(rowId)} />
  }
  const { line, title, label } = botItemTriggerCopy(trigger, t)
  const type = chatRowType(fontScale)
  const item = trigger.items[0]
  const words = (
    <>
      <View style={styles.icon}>
        <ListTodo
          size={scaledTranscriptGlyphSize(fontScale)}
          strokeWidth={2}
          color={colors.textMuted}
        />
      </View>
      <View style={styles.words}>
        <Text style={[styles.line, type]}>{line}</Text>
        {title ? (
          <Text numberOfLines={1} style={[styles.title, type]}>
            {`· ${title}`}
          </Text>
        ) : null}
      </View>
    </>
  )
  return (
    <View testID={mobileNativeChatRowId(rowId)}>
      {item && open ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={{ top: spacing.xsm, bottom: spacing.xsm }}
          onPress={() => open(item.uid)}
          style={({ pressed }) => [styles.row, pressed && pressedStyle]}
        >
          {words}
        </Pressable>
      ) : (
        <View style={styles.row}>{words}</View>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TURN_LINE_HEIGHT,
    paddingHorizontal: spacing.lg,
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  icon: { width: TRANSCRIPT_GLYPH_SLOT, alignItems: 'center' },
  words: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  // Wraps before it would cut the item's number; the title gives way first.
  line: { flexShrink: 0, maxWidth: '100%', color: colors.textSecondary },
  title: { flexShrink: 1, minWidth: 0, color: colors.textMuted }
}))
