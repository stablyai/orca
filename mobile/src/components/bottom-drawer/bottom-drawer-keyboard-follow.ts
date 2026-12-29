import type { WithTimingConfig } from 'react-native-reanimated'

/** Natively the sheet follows over the keyboard event's own duration; the page's sibling may snap (null). */
export function bottomDrawerKeyboardFollow(duration: number): WithTimingConfig | null {
  return { duration: duration || 250 }
}
