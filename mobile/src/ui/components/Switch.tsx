import { Pressable } from 'react-native'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { haptics } from '../motion/haptics'
import { duration, ease, spring } from '../motion/motion-tokens'
import { hitTarget, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'

// Paper Switch board: 51 × 31 track, 27 knob, 2 inset.
const TRACK_WIDTH = 51
const TRACK_HEIGHT = 31
const KNOB = 27
const INSET = space[0.5]
const TRAVEL = TRACK_WIDTH - KNOB - INSET * 2
const DISABLED_OPACITY = 0.5
const KNOB_SHADOW = '0px 3px 8px #00000026, 0px 1px 1px #0000000F'
const HIT_SLOP = { top: (hitTarget - TRACK_HEIGHT) / 2, bottom: (hitTarget - TRACK_HEIGHT) / 2 }

export type SwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  /** Also how a row shows a pending write: locked at 50% beside its spinner. */
  disabled?: boolean
  testID?: string
}

/** On/off that takes effect at once; the knob's side carries the state, not just the colour. */
export function Switch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled = false,
  testID
}: SwitchProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const knob = useMotionState({ translateX: value ? TRAVEL : 0 }, { spring: spring.quick })
  return (
    <Pressable
      onPress={() => {
        haptics.discreteStep()
        onValueChange(!value)
      }}
      disabled={disabled}
      hitSlop={HIT_SLOP}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      // The one checked prop both native and the page read.
      aria-checked={value}
      style={disabled ? styles.disabled : undefined}
    >
      <MotionView style={[styles.track, value ? styles.on : styles.off, TRACK_TRANSITION]}>
        <MotionView ref={knob.ref} style={[styles.knob, knob.style]} />
      </MotionView>
    </Pressable>
  )
}

const TRACK_TRANSITION = cssTransition(['backgroundColor'], duration.fast, ease.out)

const sheet = uiStyleSheet(({ colors }) => ({
  disabled: { opacity: DISABLED_OPACITY },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    padding: INSET,
    borderRadius: radius.full
  },
  on: { backgroundColor: colors.brand },
  off: { backgroundColor: colors.fillPressed },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    boxShadow: KNOB_SHADOW
  }
}))
