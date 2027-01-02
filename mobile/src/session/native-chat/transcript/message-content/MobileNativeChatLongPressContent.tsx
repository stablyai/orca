import type { ComponentProps, ReactNode } from 'react'
import { Pressable, View } from 'react-native'

// Long-press opens the message's actions, except on a reply whose words it selects. Screen readers reach that
// menu through the message's own "More actions" button (MobileNativeChatMessageMeta), so this stays out of the
// accessibility tree.
export function MobileNativeChatLongPressContent({
  onLongPress,
  selectsText = false,
  style,
  around,
  children
}: {
  onLongPress?: () => void
  selectsText?: boolean
  style: ComponentProps<typeof View>['style']
  /** Draws beside the bubble, such as a failed post's red !. */
  around?: (bubble: React.JSX.Element) => React.JSX.Element
  children: ReactNode
}): React.JSX.Element {
  const bubble = onLongPress ? (
    // Not one accessible element: screen readers keep reaching the text and controls inside, such as an
    // attached image's button.
    // Still a Pressable while the words select, so a reply's first words never remount its row.
    <Pressable
      onLongPress={selectsText ? undefined : onLongPress}
      tabIndex={selectsText ? -1 : undefined}
      accessible={false}
      style={style}
    >
      {children}
    </Pressable>
  ) : (
    <View style={style}>{children}</View>
  )
  return around ? around(bubble) : bubble
}
