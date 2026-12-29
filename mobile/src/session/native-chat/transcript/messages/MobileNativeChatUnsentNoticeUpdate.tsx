import { Pressable, Text } from 'react-native'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { chatMetaType } from './mobile-native-chat-message-styles'

/** An unsent message's way forward when only a newer Orca on the chat's computer would take it. */
export function MobileNativeChatUnsentNoticeUpdate({ fontScale }: { fontScale: number }) {
  const styles = useThemedStyles(stylesSheet)
  const { action } = useHostUpdateToast()
  // A server the computer updates has no phone action; its notice already names it.
  if (!action) {
    return null
  }
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={action.onPress}
      style={({ pressed }) => [styles.link, pressed && pressedStyle]}
    >
      <Text style={[styles.label, chatMetaType(fontScale)]}>{action.label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  link: { alignSelf: 'flex-end', paddingVertical: 2 },
  label: { color: colors.accentBlue, fontWeight: '600' }
}))
