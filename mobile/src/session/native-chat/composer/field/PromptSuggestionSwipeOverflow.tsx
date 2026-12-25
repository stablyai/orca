import { Platform, View } from 'react-native'
import { hostOs } from '../../../../platform/host-os'

const iosWeb = Platform.OS === 'web' && hostOs() === 'ios'

export const promptSuggestionSwipeStyle = iosWeb
  ? ({
      overflow: 'scroll',
      scrollbarWidth: 'none',
      overscrollBehaviorX: 'none',
      touchAction: 'pan-y'
    } as const)
  : undefined

// The iOS 26 stack yields to a horizontal scroller. Reserve a pixel without moving the text.
export function PromptSuggestionSwipeOverflow() {
  return iosWeb ? (
    <View
      aria-hidden
      pointerEvents="none"
      style={{ position: 'absolute', right: -1, top: 0, width: 1, height: 1 }}
    />
  ) : null
}
