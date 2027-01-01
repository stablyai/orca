import { Pressable } from 'react-native'
import { feedback, radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { triggerSelection } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { GlassKnob, KNOB_HEIGHT, KNOB_WIDTH } from '../glass/GlassKnob'
import { cssTransition, MotionView } from '../motion/css-transition'
import { SHEET_CURVE } from '../motion/sheet-motion-values'
import { useSwitchDrag } from './use-switch-drag'

type MobileSwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  disabled?: boolean
  testID?: string
}

const INSET = 2
export const MOBILE_SWITCH_WIDTH = 63
const TRACK_HEIGHT = KNOB_HEIGHT + INSET * 2
const TRAVEL = MOBILE_SWITCH_WIDTH - KNOB_WIDTH - INSET * 2
const TOGGLE_MS = 320
// Reaches a 44 pt target without making the row taller than its siblings.
const HIT_SLOP = { top: (44 - TRACK_HEIGHT) / 2, bottom: (44 - TRACK_HEIGHT) / 2 } as const

/** The app's one switch, on iOS 27's measurements: tap it, or slide the knob across. */
export function MobileSwitch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled = false,
  testID
}: MobileSwitchProps) {
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const change = (next: boolean) => {
    triggerSelection()
    onValueChange(next)
  }
  const drag = useSwitchDrag({ value, disabled, travel: TRAVEL, onChange: change })
  const on = drag.dragged ?? value
  const ms = reduceMotion ? 0 : TOGGLE_MS
  return (
    <Pressable
      ref={drag.trackRef}
      // Taken while disabled too, or the row under the switch would answer.
      onPress={() => {
        if (!disabled) {
          change(!value)
        }
      }}
      aria-disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      testID={testID}
      hitSlop={HIT_SLOP}
      style={[styles.touch, disabled && styles.disabled]}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.track,
            on ? styles.on : styles.off,
            cssTransition(['backgroundColor'], ms, SHEET_CURVE)
          ]}
        >
          <MotionView
            style={[
              { transform: [{ translateX: on ? TRAVEL : 0 }] },
              cssTransition(['transform'], ms, SHEET_CURVE)
            ]}
          >
            <GlassKnob held={(pressed && !disabled) || drag.dragged !== null} />
          </MotionView>
        </MotionView>
      )}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  touch: { justifyContent: 'center', flexShrink: 0 },
  disabled: { opacity: feedback.disabledOpacity },
  track: {
    width: MOBILE_SWITCH_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: radii.button,
    padding: INSET
  },
  on: { backgroundColor: colors.switchOn },
  off: { backgroundColor: colors.switchOff }
}))
