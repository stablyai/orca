import type { ComponentPropsWithRef } from 'react'
import { Platform, View } from 'react-native'
import { hostOs } from '../../../../platform/host-os'

const iosWeb = Platform.OS === 'web' && hostOs() === 'ios'
const swipeStyle = {
  overflow: 'scroll',
  scrollbarWidth: 'none',
  overscrollBehaviorX: 'none',
  touchAction: 'pan-y'
} as const

// iOS 26's stack yields to horizontal scrollers. One inert pixel gives WebKit priority over
// the full-screen back swipe, while pan-y leaves the horizontal drag to the suggestion.
export function PromptSuggestionSwipeTarget({
  enabled,
  children,
  style,
  ...props
}: ComponentPropsWithRef<typeof View> & { enabled: boolean }) {
  const reserve = enabled && iosWeb
  return (
    <View {...props} style={[style, reserve && swipeStyle]}>
      {children}
      {reserve ? (
        <View
          aria-hidden
          pointerEvents="none"
          style={{ position: 'absolute', right: -1, top: 0, width: 1, height: 1 }}
        />
      ) : null}
    </View>
  )
}
