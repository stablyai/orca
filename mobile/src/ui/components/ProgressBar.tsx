import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { spring } from '../motion/motion-tokens'
import { pressScaleStyle } from '../motion/press-motion'
import { hitTarget, radius, space } from '../theme/tokens'
import { textVariants } from '../theme/typography'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

const TRACK_HEIGHT = 4
// Grows the one-line Cancel to a 44 pt target without moving it; padding, as the page ignores hitSlop.
const CANCEL_OUTSET = (hitTarget - textVariants.subhead.lineHeight) / 2

export type ProgressBarProps = {
  // What is happening; truncates to one line.
  label: string
  // The known amount, as "3 of 8"; never wraps.
  count: string
  // 0 to 1.
  progress: number
  // Only when stopping is harmless.
  cancel?: { label: string; onPress: () => void }
}

/** Determinate progress for work of 3 s or more; never swapped in for a spinner mid-task. */
export function ProgressBar({
  label,
  count,
  progress,
  cancel
}: ProgressBarProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const [trackWidth, setTrackWidth] = useState(0)
  const fraction = Number.isFinite(progress) ? Math.min(Math.max(progress, 0), 1) : 0
  return (
    <View style={styles.root}>
      <View
        accessible
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={count}
        style={styles.root}
      >
        <View style={styles.header}>
          <Text variant="subhead" numberOfLines={1} style={styles.label}>
            {label}
          </Text>
          <Text variant="footnote" tone="mutedForeground" style={styles.count}>
            {count}
          </Text>
        </View>
        <View
          style={styles.track}
          onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
        >
          {/* Mounted per measured width, so a first layout or a resize lands at rest. */}
          {trackWidth > 0 ? (
            <Fill key={trackWidth} fraction={fraction} trackWidth={trackWidth} />
          ) : null}
        </View>
      </View>
      {cancel ? (
        <Pressable role="button" onPress={cancel.onPress} style={styles.cancel}>
          {({ pressed }) => (
            <MotionView style={pressScaleStyle(pressed, reduceMotion)}>
              <Text variant="subhead" tone="brandText">
                {cancel.label}
              </Text>
            </MotionView>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

// A full-width fill slid left by what's left, so it moves by transform; the track clips it.
function Fill({ fraction, trackWidth }: { fraction: number; trackWidth: number }) {
  const styles = useUiStyles(sheet)
  const motion = useMotionState(
    { translateX: -(1 - fraction) * trackWidth },
    { spring: spring.quick }
  )
  return <MotionView ref={motion.ref} style={[styles.fill, motion.style]} />
}

const sheet = uiStyleSheet(({ colors }) => ({
  root: { gap: space[2] },
  header: { flexDirection: 'row', alignItems: 'baseline', gap: space[3] },
  label: { flex: 1, minWidth: 0 },
  count: { flexShrink: 0 },
  track: {
    height: TRACK_HEIGHT,
    borderRadius: radius.full,
    backgroundColor: colors.fill,
    overflow: 'hidden'
  },
  fill: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.full,
    backgroundColor: colors.brand
  },
  cancel: { alignSelf: 'flex-start', padding: CANCEL_OUTSET, margin: -CANCEL_OUTSET }
}))
