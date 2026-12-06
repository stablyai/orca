import { useEffect, useState } from 'react'
import { Animated, Easing, Platform } from 'react-native'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { View } from '../../ui/primitives'

// Paper Progress › Bar's 4 pt track and brand fill, as a sweeping segment for work that reports no
// fraction, such as a clone.
const TRACK_WIDTH = 180
const SEGMENT_WIDTH = 54
const SWEEP_MS = 1100
const useNativeDriver = Platform.OS !== 'web'

export function IndeterminateProgressBar({ accessibilityLabel }: { accessibilityLabel: string }) {
  // Unknown counts as reduced, as the browser's load line does.
  const reducedMotion = useReducedMotionEnabled() !== false
  const [offset] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (reducedMotion) {
      offset.setValue(0.5)
      return
    }
    const sweep = Animated.loop(
      Animated.timing(offset, {
        toValue: 1,
        duration: SWEEP_MS,
        // Paper's ease.linear: spinners and progress only.
        easing: Easing.linear,
        isInteraction: false,
        useNativeDriver
      })
    )
    offset.setValue(0)
    sweep.start()
    return () => sweep.stop()
  }, [offset, reducedMotion])
  const translateX = offset.interpolate({
    inputRange: [0, 1],
    outputRange: [-SEGMENT_WIDTH, TRACK_WIDTH]
  })
  return (
    <View
      className="h-1 w-45 overflow-hidden rounded-full bg-fill"
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
    >
      <Animated.View style={{ transform: [{ translateX }] }}>
        <View className="h-1 w-[54px] rounded-full bg-brand" />
      </Animated.View>
    </View>
  )
}
