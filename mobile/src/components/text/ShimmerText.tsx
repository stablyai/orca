import { useEffect, useId, useMemo, useState } from 'react'
import {
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle
} from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'

// The page's band (use-working-motion.web.ts).
const VEIL_WIDTHS = 3
const CROSSING_MS = 2_000
// How much of the surface over textPrimary reads as textMuted.
const VEIL_OPACITY = { dark: 0.5, light: 0.39 } as const

/**
 * One line of live-work words with a soft band of light crossing them. Native text can't be filled with
 * a gradient, so a veil of the surface's own colour slides over it, and its gap is the band.
 */
export function ShimmerText({
  children,
  style,
  active = true,
  numberOfLines = 1,
  surfaceColor,
  maxFontSizeMultiplier
}: {
  children: string
  style: StyleProp<TextStyle>
  active?: boolean
  /** 0 lets the words wrap. */
  numberOfLines?: number
  /** What the words lie on, where it isn't a sheet; the page needs none. */
  surfaceColor?: string
  maxFontSizeMultiplier?: number
}) {
  const colors = useMobileColors()
  const scheme = useMobileColorScheme()
  const reducedMotion = useReduceMotion()
  const [width, setWidth] = useState(0)
  const [progress] = useState(() => new Animated.Value(0))
  const moving = active && !reducedMotion
  useEffect(() => {
    if (!moving) {
      return undefined
    }
    progress.setValue(0)
    const crossing = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: CROSSING_MS,
        easing: Easing.linear,
        // Decorative loops must not hold up interaction-scheduled list rendering.
        isInteraction: false,
        useNativeDriver: true
      })
    )
    crossing.start()
    return () => crossing.stop()
  }, [moving, progress])
  // A new node per render would re-attach to the native loop each time.
  const translateX = useMemo(
    () =>
      progress.interpolate({ inputRange: [0, 1], outputRange: [-width * (VEIL_WIDTHS - 1), 0] }),
    [progress, width]
  )
  const id = `shimmer-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (!moving) {
    return (
      <Text
        style={[style, { color: colors.textMuted }]}
        numberOfLines={numberOfLines}
        maxFontSizeMultiplier={maxFontSizeMultiplier}
      >
        {children}
      </Text>
    )
  }
  const surface = surfaceColor ?? colors.sheetGroup
  const veil = VEIL_OPACITY[scheme]
  return (
    <View style={styles.box} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <Text
        // Muted until the veil has a width to cover it with.
        style={[style, { color: width === 0 ? colors.textMuted : colors.textPrimary }]}
        numberOfLines={numberOfLines}
        maxFontSizeMultiplier={maxFontSizeMultiplier}
      >
        {children}
      </Text>
      <Animated.View
        pointerEvents="none"
        style={[styles.veil, { width: width * VEIL_WIDTHS, transform: [{ translateX }] }]}
      >
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0.4" stopColor={surface} stopOpacity={veil} />
              <Stop offset="0.5" stopColor={surface} stopOpacity={0} />
              <Stop offset="0.6" stopColor={surface} stopOpacity={veil} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${id})`} />
        </Svg>
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { flexShrink: 1, overflow: 'hidden' },
  veil: { position: 'absolute', top: 0, bottom: 0, left: 0 }
})
