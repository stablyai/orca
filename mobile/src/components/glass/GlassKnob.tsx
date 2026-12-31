import { View, type ViewStyle } from 'react-native'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { cssTransition, MotionView } from '../motion/css-transition'
import type { MotionCurve } from '../motion/sheet-motion-values'

export const KNOB_WIDTH = 38
export const KNOB_HEIGHT = 24
const LIFT_MS = 260
const LIFT_CURVE: MotionCurve = [0.34, 1.4, 0.64, 1]

/** The white capsule of a switch or slider. Held, it swells and clears into glass over its track. */
export function GlassKnob({ held }: { held: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const lifted = held
  const ease = cssTransition(['transform', 'opacity'], reduceMotion ? 0 : LIFT_MS, LIFT_CURVE)
  const scale =
    lifted && !reduceMotion ? [{ scaleX: 1.42 }, { scaleY: 1.5 }] : [{ scaleX: 1 }, { scaleY: 1 }]
  return (
    <View style={styles.box}>
      <MotionView
        style={[styles.face, styles.white, { opacity: lifted ? 0 : 1, transform: scale }, ease]}
      />
      <MotionView
        style={[styles.face, styles.glass, { opacity: lifted ? 1 : 0, transform: scale }, ease]}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => {
  const glass: ViewStyle = {
    backgroundColor: scheme === 'dark' ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.34)',
    boxShadow:
      scheme === 'dark'
        ? 'inset 0 0 0 0.5px rgba(255, 255, 255, 0.5), inset 1px 1px 3px rgba(255, 255, 255, 0.4), inset -1px -1px 3px rgba(120, 170, 255, 0.35), 0 4px 12px rgba(0, 0, 0, 0.35)'
        : 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.14), inset 1px 1px 3px rgba(255, 255, 255, 0.95), inset -1px -1px 3px rgba(90, 150, 255, 0.3), 0 4px 12px rgba(0, 0, 0, 0.16)'
  }
  return {
    box: { width: KNOB_WIDTH, height: KNOB_HEIGHT },
    face: {
      position: 'absolute',
      left: 0,
      top: 0,
      width: KNOB_WIDTH,
      height: KNOB_HEIGHT,
      borderRadius: radii.button
    },
    white: { backgroundColor: colors.switchKnob, boxShadow: '0px 1px 4px rgba(0, 0, 0, 0.16)' },
    glass
  }
})
