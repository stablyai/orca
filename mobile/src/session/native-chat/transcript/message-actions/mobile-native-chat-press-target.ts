import type { GestureResponderEvent } from 'react-native'
import type { MobileNativeChatQuoteTarget } from './mobile-native-chat-message-quote'

/** Reads the pressed paragraph hint from a native long-press event using vertical position within the bubble. */
export function readMobileNativeChatPressQuoteTarget(
  event?: GestureResponderEvent,
  containerHeight?: number
): MobileNativeChatQuoteTarget | undefined {
  const locationY = event?.nativeEvent?.locationY
  if (
    typeof locationY === 'number' &&
    Number.isFinite(locationY) &&
    typeof containerHeight === 'number' &&
    containerHeight > 0
  ) {
    return { verticalRatio: Math.min(1, Math.max(0, locationY / containerHeight)) }
  }
  return undefined
}
