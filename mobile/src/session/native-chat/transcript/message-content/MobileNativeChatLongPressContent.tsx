import type { ComponentProps, ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

const LONG_PRESS_ACTION = 'longpress'

// Long-press opens the message's actions: on Android for every message, elsewhere for your own message
// (replies keep native inline selection there).
export function MobileNativeChatLongPressContent({
  onLongPress,
  ownMessage = false,
  style,
  children
}: {
  onLongPress?: () => void
  /** Your own message: one screen-reader element whose "More actions" opens the menu, since its actions
   *  have no button of their own. */
  ownMessage?: boolean
  style: ComponentProps<typeof View>['style']
  children: ReactNode
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (!onLongPress) {
    return <View style={style}>{children}</View>
  }
  return ownMessage ? (
    <Pressable
      onLongPress={onLongPress}
      accessible
      accessibilityActions={[
        { name: LONG_PRESS_ACTION, label: t('chat.message.moreActions', 'More actions') }
      ]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === LONG_PRESS_ACTION) {
          onLongPress()
        }
      }}
      style={style}
    >
      {children}
    </Pressable>
  ) : (
    // Not one accessible element: screen readers keep reaching the text and controls inside.
    <Pressable onLongPress={onLongPress} accessible={false} style={style}>
      {children}
    </Pressable>
  )
}
