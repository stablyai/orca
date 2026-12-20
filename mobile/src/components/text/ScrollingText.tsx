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

/**
 * One line of text that scrolls back and forth while it overflows its box, so a long model name
 * (custom provider prefix included) can be read in full on a narrow phone. When it fits, or
 * Reduce Motion is on, it stays a plain truncated line. It replaces the Text for that line, so
 * `textStyle` carries the surrounding type and colour; the box keeps the line's height.
 */
export function ScrollingText({
  text,
  textStyle
}: {
  text: string
  /** Type and colour for the label, as the Text it replaces would take. */
  textStyle?: StyleProp<TextStyle>
}): React.JSX.Element {
  const reduceMotion = useReduceMotion()
  const [boxWidth, setBoxWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const progress = useRef(new Animated.Value(0)).current
  const scrolling = boxWidth > 0 && contentWidth > boxWidth + 1 && !reduceMotion
  const distance = scrolling ? contentWidth - boxWidth : 0
  const travelMs = scrollingTextTravelMs(distance)

  useEffect(() => {
    if (!scrolling) {
      progress.stopAnimation()
      progress.setValue(0)
      return undefined
    }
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
  }, [progress, scrolling, travelMs])

  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [0, -distance] })
  const onBoxLayout = (event: LayoutChangeEvent): void =>
    setBoxWidth(event.nativeEvent.layout.width)
  const onProbeLayout = (event: LayoutChangeEvent): void =>
    setContentWidth(event.nativeEvent.layout.width)
  // RN Web's one-line Text clips to its box (max-width 100%, nowrap, ellipsis); undo that on the
  // scrolling line so it lays out at its full width inside the clipped box.
  const webUnclipped = Platform.OS === 'web' ? WEB_UNCLIPPED : null

  return (
    <View style={styles.box} onLayout={onBoxLayout}>
      {scrolling ? (
        <Animated.View
          style={[styles.track, { width: contentWidth, transform: [{ translateX }] }]}
        >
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
          An absolute child with no insets is measured at its max content width on native, and the
          nowrap/visible override keeps the web page from clipping it to the box. */}
      <Text
        pointerEvents="none"
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onLayout={onProbeLayout}
        style={[textStyle, styles.probe, webUnclipped]}
        numberOfLines={1}
      >
        {text}
      </Text>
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
  }
})
