import { useCallback } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import { pressFeedbackStyle } from '../../../../components/controls/press-feedback'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'

/** A card's button gives a little under the finger, as the app's other filled shapes do. */
export function useMobileNativeChatCardPress(): (pressed: boolean) => StyleProp<ViewStyle> {
  const reduceMotion = useReduceMotion()
  return useCallback(
    (pressed) => pressFeedbackStyle('surface', pressed, { fill: 'transparent', reduceMotion }),
    [reduceMotion]
  )
}
