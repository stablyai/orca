import type { ReactNode } from 'react'
import { Pressable, Text } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { pressedStyle, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  noticeLineHit,
  scaledType,
  TRANSCRIPT_TEXT_INDENT
} from '../messages/mobile-native-chat-message-styles'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'

/** A notice as one muted line on the text column; a tap shows what it cuts. */
export function MobileNativeChatQuietNotice({
  children,
  fontScale,
  disclosureKey,
  indented = true,
  onLongPress
}: {
  children: ReactNode
  fontScale: number
  /** Where the transcript remembers that this notice shows whole. */
  disclosureKey?: string
  /** False inside a block already on the text column. */
  indented?: boolean
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const [whole, setWhole] = useMobileNativeChatDisclosure(disclosureKey, false)
  const { fontSize } = type.chatMeta
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: whole }}
      onPress={() => setWhole(!whole)}
      onLongPress={onLongPress}
      style={({ pressed }) => [noticeLineHit, indented && styles.indented, pressed && pressedStyle]}
    >
      <Text
        // Selectable text would take the tap that opens the line.
        selectable={whole && INLINE_TEXT_SELECTION}
        numberOfLines={whole ? undefined : 1}
        style={[styles.notice, scaledType(fontSize, fontScale, type.chatRow.lineHeight - fontSize)]}
      >
        {children}
      </Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  indented: { marginLeft: TRANSCRIPT_TEXT_INDENT },
  notice: { color: colors.textMuted }
}))
