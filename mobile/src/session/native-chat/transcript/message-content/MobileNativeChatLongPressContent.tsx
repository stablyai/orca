import type { ComponentProps, ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

// Android uses a message-actions long press; other platforms keep native inline selection.
export function MobileNativeChatLongPressContent({
  onLongPress,
  notice,
  noticeOpensActions,
  style,
  children
}: {
  onLongPress?: () => void
  notice?: string
  /** The notice opens the message's actions (a retained send's Retry or Remove). */
  noticeOpensActions?: boolean
  style: ComponentProps<typeof View>['style']
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const noticeActionLabel = noticeOpensActions
    ? t('chat.messageActionsSheet.messageActions', 'Message actions')
    : undefined
  const bodyStyle = notice ? [style, styles.deliveryBubble] : style
  const body = onLongPress ? (
    // Not one accessible element: screen readers keep reaching the text and controls inside.
    <Pressable onLongPress={onLongPress} accessible={false} style={bodyStyle}>
      {children}
    </Pressable>
  ) : (
    <View style={bodyStyle}>{children}</View>
  )
  if (!notice) {
    return body
  }
  const label = (
    <Text style={noticeActionLabel ? styles.mutedNotice : styles.unsentNotice}>{notice}</Text>
  )
  return (
    <View style={styles.deliveryBody}>
      {body}
      {noticeActionLabel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={notice}
          accessibilityHint={noticeActionLabel}
          onPress={onLongPress}
        >
          {label}
        </Pressable>
      ) : (
        label
      )}
    </View>
  )
}
