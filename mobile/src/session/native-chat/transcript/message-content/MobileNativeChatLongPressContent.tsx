import type { ComponentProps, ReactNode } from 'react'
import { Pressable, View } from 'react-native'

// Long-press opens the message's actions, except on an agent's reply in the chat page, where it selects
// text in place and the composer's selection tab offers them. Screen readers reach that menu through the
// message's own "More actions" button (MobileNativeChatMessageMeta), so this stays out of the accessibility tree.
export function MobileNativeChatLongPressContent({
  onLongPress,
  style,
  children
}: {
  onLongPress?: () => void
  style: ComponentProps<typeof View>['style']
  children: ReactNode
}): React.JSX.Element {
  return onLongPress ? (
    // Not one accessible element: screen readers keep reaching the text and controls inside, such as an
    // attached image's button.
    <Pressable onLongPress={onLongPress} accessible={false} style={style}>
      {children}
    </Pressable>
  ) : (
    <View style={style}>{children}</View>
  )
}
