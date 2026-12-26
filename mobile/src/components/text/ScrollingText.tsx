import { useEffect, useRef, useState } from 'react'
import {
  Animated,
  Easing,
  Platform,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle
} from 'react-native'
import {
  SCROLLING_TEXT_HOLD_MS,
  scrollingTextTravelMs
} from '../../../../src/shared/text/scrolling-text-timing'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'

// Native measures the untruncated line inside a Text of this width (Yoga constrains an absolute
// child without a width to its parent's width, so the probe cannot rely on its own content).
const PROBE_WIDTH = 10_000

/**
 * One line of text that scrolls back and forth while it overflows its box, so a long model name
 * (custom provider prefix included) can be read in full on a narrow phone. When it fits, or when
 * `active` is off, it stays a plain truncated line; with Reduce Motion on it keeps the one-line
 * ellipsis, or wraps when `reduceMotionWrap` is set (the model-row fallback that keeps the whole
 * name readable). Row callers pass their row's activity as `active`; standalone pills leave it on.
 * It replaces the Text for that line, so `textStyle` carries the surrounding type and colour.
 */
export function ScrollingText({
  text,
  textStyle,
  active = true,
  reduceMotionWrap = false,
  wrapLines
}: {
  text: string
  /** Type and colour for the label, as the Text it replaces would take. */
  textStyle?: StyleProp<TextStyle>
  /** Whether the label may scroll; false keeps the truncated line (e.g. an inactive list row). */
  active?: boolean
  /** With Reduce Motion on, wrap the label instead of cutting it to one line. */
  reduceMotionWrap?: boolean
  /** Most lines the wrapped label may take; undefined lets it wrap freely. */
  wrapLines?: number
}): React.JSX.Element {
  const reduceMotion = useReduceMotion()
  const [boxWidth, setBoxWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const progress = useRef(new Animated.Value(0)).current
  const scrolling = active && !reduceMotion && boxWidth > 0 && contentWidth > boxWidth + 1
  const distance = scrolling ? contentWidth - boxWidth : 0
  const travelMs = scrollingTextTravelMs(distance)

  useEffect(() => {
    if (!scrolling) {
      progress.stopAnimation()
      progress.setValue(0)
      return undefined
    }
    // A new label starts from the left edge instead of the offset the old one stopped at.
    progress.setValue(0)
    const useNativeDriver = Platform.OS !== 'web'
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(progress, {
          toValue: 1,
          duration: travelMs,
          delay: SCROLLING_TEXT_HOLD_MS,
          easing: Easing.linear,
          isInteraction: false,
          useNativeDriver
        }),
        Animated.timing(progress, {
          toValue: 0,
          duration: travelMs,
          delay: SCROLLING_TEXT_HOLD_MS,
          easing: Easing.linear,
          isInteraction: false,
          useNativeDriver
        })
      ])
    )
    loop.start()
    return () => loop.stop()
  }, [progress, scrolling, text, travelMs])

  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [0, -distance] })
  const onBoxLayout = (event: LayoutChangeEvent): void =>
    setBoxWidth(event.nativeEvent.layout.width)
  // RN Web's one-line Text clips to its box (max-width 100%, nowrap, ellipsis); undo that on the
  // scrolling line and the probe so they lay out at the full width inside the clipped box.
  const webUnclipped = Platform.OS === 'web' ? WEB_UNCLIPPED : null

  if (reduceMotion && reduceMotionWrap) {
    return (
      <View style={styles.box} onLayout={onBoxLayout}>
        <Text style={textStyle} numberOfLines={wrapLines}>
          {text}
        </Text>
      </View>
    )
  }

  return (
    <View style={styles.box} onLayout={onBoxLayout}>
      {scrolling ? (
        <Animated.View style={[styles.track, { width: contentWidth, transform: [{ translateX }] }]}>
          <Text style={[textStyle, styles.unclipped, webUnclipped]} numberOfLines={1}>
            {text}
          </Text>
        </Animated.View>
      ) : (
        <Text style={textStyle} numberOfLines={1} ellipsizeMode="tail">
          {text}
        </Text>
      )}
      {/* The full line, laid out unconstrained so its width tells whether the box can show it.
          Native reports the line's width through onTextLayout inside an explicit-width probe;
          the web page only has the view's own layout, which the nowrap override keeps unclipped. */}
      {Platform.OS === 'web' ? (
        <Text
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
          style={[textStyle, styles.probe, webUnclipped]}
          numberOfLines={1}
        >
          {text}
        </Text>
      ) : (
        <Text
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onTextLayout={(event) => {
            const width = event.nativeEvent.lines[0]?.width
            if (width !== undefined) {
              setContentWidth(width)
            }
          }}
          style={[textStyle, styles.probe, styles.nativeProbe]}
          numberOfLines={1}
        >
          {text}
        </Text>
      )}
    </View>
  )
}

const WEB_UNCLIPPED = {
  whiteSpace: 'nowrap',
  maxWidth: 'none',
  overflow: 'visible',
  textOverflow: 'clip'
} as unknown as TextStyle

const styles = StyleSheet.create({
  box: {
    flexShrink: 1,
    minWidth: 0,
    overflow: 'hidden'
  },
  track: {
    flexDirection: 'row',
    alignSelf: 'flex-start'
  },
  unclipped: {
    flexShrink: 0
  },
  probe: {
    position: 'absolute',
    left: 0,
    top: 0,
    opacity: 0
  },
  nativeProbe: {
    width: PROBE_WIDTH
  }
})
