import { useLayoutEffect, useState, type ReactNode } from 'react'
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
  // Layout effect: a fade the leaving wait decides must hide its content before the first paint.
  useLayoutEffect(() => {
    if (animate === 'after-wait' ? !longWaitJustEnded() : !animate) {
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
      // A screen covered mid-fade runs this again on return, with nothing left to fade.
      opacity.setValue(1)
    }
    // Mount only: a later change of `animate` never replays the fade.
  }, [])
  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>
}
