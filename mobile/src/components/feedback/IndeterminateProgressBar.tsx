import { useEffect, useState } from 'react'
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

// The download bar's track (180×4) for work that reports no fraction, such as a clone.
const TRACK_WIDTH = 180
const SEGMENT_WIDTH = 54
const SWEEP_MS = 1100
const useNativeDriver = Platform.OS !== 'web'

export function IndeterminateProgressBar({ accessibilityLabel }: { accessibilityLabel: string }) {
  const styles = useThemedStyles(stylesSheet)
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
        easing: Easing.inOut(Easing.quad),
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
      style={styles.track}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
    >
      <Animated.View style={[styles.segment, { transform: [{ translateX }] }]} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  track: {
    width: TRACK_WIDTH,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised
  },
  segment: {
    ...StyleSheet.absoluteFill,
    width: SEGMENT_WIDTH,
    borderRadius: 2,
    backgroundColor: colors.textSecondary
  }
}))
