import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Platform, type StyleProp, type ViewStyle } from 'react-native'
import { longWaitJustEnded } from '../feedback/spinner-wait'

const ARRIVAL_FADE_MS = 150

/**
 * Fades its content in once, on mount: a state that arrives into a slot drawn empty, such as agent
 * dots filling in when the live read lands over stored rows. Without `animate` it shows at once, and
 * `after-wait` fades only content that takes the place of a wait long enough for a spinner.
 */
export function ArrivalFade({
  animate,
  style,
  children
}: {
  animate: boolean | 'after-wait'
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const [opacity] = useState(() => new Animated.Value(animate === true ? 0 : 1))
  const arrived = useRef(false)
  // Layout effect: a fade the leaving wait decides must hide its content before the first paint.
  useLayoutEffect(() => {
    // Shown again from behind another tab or screen, this effect reruns over content that already arrived.
    const arrives = !arrived.current && (animate === 'after-wait' ? longWaitJustEnded() : animate)
    arrived.current = true
    if (!arrives) {
      return undefined
    }
    if (animate === 'after-wait') {
      opacity.setValue(0)
    }
    const fade = Animated.timing(opacity, {
      toValue: 1,
      duration: ARRIVAL_FADE_MS,
      easing: Easing.out(Easing.quad),
      isInteraction: false,
      useNativeDriver: Platform.OS !== 'web'
    })
    fade.start()
    return () => {
      fade.stop()
      opacity.setValue(1)
    }
    // Mount only: a later change of `animate` never replays the fade.
  }, [])
  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>
}
