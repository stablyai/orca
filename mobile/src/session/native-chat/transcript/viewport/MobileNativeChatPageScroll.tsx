import type { Ref } from 'react'
import {
  ScrollView,
  View,
  type ScrollViewProps,
  type ViewStyle,
  type ScrollViewInstance
} from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
// Reverse anchoring gives scrollTop=0 at the tail and negative offsets above; disable browser anchoring because the list restores parked readers itself.
export function MobileNativeChatPageScroll({
  ref,
  children,
  contentContainerStyle,
  ...props
}: ScrollViewProps & { ref?: Ref<ScrollViewInstance> }) {
  const pageScroll = useThemedStyles(pageScrollSheet)
  return (
    <ScrollView
      ref={ref}
      {...props}
      style={pageScroll.endAnchored}
      contentContainerStyle={pageScroll.content}
    >
      <View style={contentContainerStyle}>{children}</View>
    </ScrollView>
  )
}

// RN Web passes it through to CSS; ViewStyle doesn't name it.
type EndAnchored = ViewStyle & { overflowAnchor: 'none' }

const pageScrollSheet = themedStyleSheet((colors) => {
  const endAnchored: EndAnchored = {
    flexDirection: 'column-reverse',
    overflowAnchor: 'none',
    // Opaque scroller layer: some Android GPUs draw its transparent pixels black during selection (#36553).
    backgroundColor: colors.chatCanvas
  }
  return {
    endAnchored,
    // A short chat still fills the screen from the top.
    content: { flexGrow: 1, flexShrink: 0 }
  }
})

export function MobileNativeChatPageBottomSpacer({ height }: { height: number }) {
  return <div aria-hidden="true" data-chat-bottom-spacer="" style={{ height }} />
}
