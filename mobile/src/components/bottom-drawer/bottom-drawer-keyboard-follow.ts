import { Easing, type WithTimingConfig } from 'react-native-reanimated'
import { hostOs } from '../../platform/host-os'
import { KEYBOARD_CURVE } from '../motion/keyboard-follow'

/** Natively the sheet follows over the keyboard event's own duration; the page's sibling may snap (null). */
export function bottomDrawerKeyboardFollow(duration: number): WithTimingConfig | null {
  return {
    duration: duration || 250,
    // Android tells of its keyboard once it moves, so a slow start would leave the sheet under it.
    ...(hostOs() === 'android' && { easing: Easing.bezier(...KEYBOARD_CURVE) })
  }
}
