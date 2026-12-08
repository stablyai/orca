import type { ReactNode } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { cn, View } from '../../../../ui/primitives'
import {
  useMobileNativeChatLowerGeometry,
  useMobileNativeChatLowerRegion
} from '../../lower-region/mobile-native-chat-lower-region-context'

/** Where a prompt card over the composer sits: capped so the conversation stays visible above it. */
export function MobileNativeChatPromptCardSlot({
  collapsed = false,
  answering = false,
  arriving = false,
  onLayout,
  children
}: {
  collapsed?: boolean
  answering?: boolean
  arriving?: boolean
  onLayout?: (event: LayoutChangeEvent) => void
  children: ReactNode
}): React.JSX.Element {
  const lower = useMobileNativeChatLowerRegion()
  const { allocationHeight } = useMobileNativeChatLowerGeometry()
  return (
    <View
      // Leave the conversation visible above the question, as desktop caps its card; a rising card
      // clips to its own slot so it never draws over the composer.
      className={
        collapsed
          ? 'hidden'
          : cn(
              'min-h-0 shrink',
              !lower && (answering ? 'max-h-full' : 'max-h-[60%]'),
              arriving && 'overflow-hidden'
            )
      }
      style={
        !collapsed && lower
          ? { maxHeight: (allocationHeight ?? 0) * (answering ? 1 : 0.6) }
          : undefined
      }
      onLayout={
        onLayout &&
        ((event) => {
          if (!lower || allocationHeight !== null) {
            onLayout(event)
          }
        })
      }
    >
      {children}
    </View>
  )
}
