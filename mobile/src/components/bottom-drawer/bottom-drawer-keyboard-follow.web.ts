import { Easing, type WithTimingConfig } from 'react-native-reanimated'
import { KEYBOARD_CURVE } from '../motion/keyboard-follow'

/** Beside a moving keyboard the sheet eases with it; after one that has stopped it lands at once. */
export function bottomDrawerKeyboardFollow(duration: number): WithTimingConfig | null {
  return duration === 0 ? null : { duration, easing: Easing.bezier(...KEYBOARD_CURVE) }
}
