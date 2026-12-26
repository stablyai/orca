import type { ComponentProps, ReactNode } from 'react'
import { Pressable, type View } from 'react-native'

// Long-press opens the message's actions, except on a reply whose words select in place, which passes none.
// Screen readers reach that menu through the message's own "More actions" button
// (MobileNativeChatMessageMeta), so this stays out of the accessibility tree.
export function MobileNativeChatLongPressContent({
  onLongPress,
  style,
  around,
  children
}: {
  onLongPress?: () => void
  style: ComponentProps<typeof View>['style']
  /** Draws beside the bubble, such as a failed post's red !. */
  around?: (bubble: React.JSX.Element) => React.JSX.Element
  children: ReactNode
}): React.JSX.Element {
  const bubble = (
    // Not one accessible element: screen readers keep reaching the text and controls inside, such as an
    // attached image's button. A Pressable even without a handler, so losing it never remounts the row.
    // Without one it does nothing, so the keyboard skips it.
    <Pressable
      onLongPress={onLongPress}
      tabIndex={onLongPress ? undefined : -1}
      accessible={false}
      style={style}
    >
      {children}
    </Pressable>
  )
  return around ? around(bubble) : bubble
}
