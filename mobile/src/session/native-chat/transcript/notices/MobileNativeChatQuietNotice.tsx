import { useState, type ReactNode } from 'react'
import { Text } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { scaledType, TRANSCRIPT_TEXT_INDENT } from '../messages/mobile-native-chat-message-styles'

/** A notice as one muted line on the text column; a tap shows what it cuts. */
export function MobileNativeChatQuietNotice({
  children,
  fontScale
}: {
  children: ReactNode
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const [whole, setWhole] = useState(false)
  const { fontSize } = type.chatMeta
  return (
    <Text
      selectable={INLINE_TEXT_SELECTION}
      numberOfLines={whole ? undefined : 1}
      accessibilityRole="button"
      accessibilityState={{ expanded: whole }}
      onPress={() => setWhole(!whole)}
      style={[styles.notice, scaledType(fontSize, fontScale, type.chatRow.lineHeight - fontSize)]}
    >
      {children}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  notice: { marginLeft: TRANSCRIPT_TEXT_INDENT, color: colors.textMuted }
}))
