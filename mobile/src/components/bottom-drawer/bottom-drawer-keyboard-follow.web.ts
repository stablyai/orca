import { Easing, type WithTimingConfig } from 'react-native-reanimated'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { hostOs } from '../../platform/host-os'

const IOS_FOLLOW = { duration: 250, easing: Easing.bezier(...EASE_OUT) }

// The shell reports iOS's keyboard as it starts to move, Android's once it has stopped: ease beside one, land at once after the other.
export function bottomDrawerKeyboardFollow(_duration: number): WithTimingConfig | null {
  return hostOs() === 'android' ? null : IOS_FOLLOW
}
