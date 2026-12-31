import { Pressable } from 'react-native'
import Animated from 'react-native-reanimated'

/** A Pressable that `cssTransition` styles go on. */
export const MotionPressable = Animated.createAnimatedComponent(Pressable)
