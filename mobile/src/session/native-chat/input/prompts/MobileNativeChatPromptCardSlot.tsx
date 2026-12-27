import type { ReactNode } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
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
  const styles = useThemedStyles(stylesSheet)
  const lower = useMobileNativeChatLowerRegion()
  const { allocationHeight } = useMobileNativeChatLowerGeometry()
  return (
    <View
      style={
        collapsed
          ? styles.collapsed
          : [
              styles.shown,
              answering && styles.answering,
              lower && { maxHeight: (allocationHeight ?? 0) * (answering ? 1 : 0.6) },
              arriving && styles.arriving
            ]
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

const stylesSheet = themedStyleSheet(() => ({
  collapsed: { display: 'none' },
  // Clips the rising card to its own slot so it never draws over the composer.
  arriving: { overflow: 'hidden' },
  // Leave the conversation visible above the question, as desktop caps its card.
  shown: { flexShrink: 1, minHeight: 0, maxHeight: '60%' },
  answering: { maxHeight: '100%' }
}))
