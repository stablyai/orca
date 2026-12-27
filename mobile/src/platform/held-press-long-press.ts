import type { ViewStyle } from 'react-native'

// RNW holds a press past contextmenu only with onLongPress; body user-select:none stops touchcancel
export function keepHeldPressThroughLongPress(): void {}

// A finger drifting on a held button must not pan the page: the browser would cancel the touch.
export const heldPressStyle: ViewStyle & { touchAction: 'none' } = { touchAction: 'none' }
