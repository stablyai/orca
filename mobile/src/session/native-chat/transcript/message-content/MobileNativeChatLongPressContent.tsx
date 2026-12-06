import type { ReactNode } from 'react'
import { Pressable, View } from '../../../../ui/primitives'

// Android uses a message-actions long press; other platforms keep native inline selection.
export function MobileNativeChatLongPressContent({
  onLongPress,
  className,
  children
}: {
  onLongPress?: () => void
  className?: string
  children: ReactNode
}): React.JSX.Element {
  return onLongPress ? (
    // Not one accessible element: screen readers keep reaching the text and controls inside.
    <Pressable onLongPress={onLongPress} accessible={false} className={className}>
      {children}
    </Pressable>
  ) : (
    <View className={className}>{children}</View>
  )
}
