import { StyleSheet, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { MotionView } from '../../components/motion/css-transition'
import { spinLoop } from '../motion/loop-motion'
import { space, type UiColorName } from '../theme/tokens'
import { useUiColors } from '../theme/ui-theme'
import { Text } from './Text'

const SIZE = 20
const STROKE_WIDTH = 2

// The board's eight spokes clockwise from 12, each with its opacity: the head leads, the tail fades.
const SPOKES = [
  ['M10 5V1', 1],
  ['M13.54 6.46L16.36 3.64', 0.3],
  ['M15 10H19', 0.3],
  ['M13.54 13.54L16.36 16.36', 0.35],
  ['M10 15V19', 0.45],
  ['M6.46 13.54L3.64 16.36', 0.55],
  ['M5 10H1', 0.7],
  ['M6.46 6.46L3.64 3.64', 0.85]
] as const

// Standalone on a surface, or in a button's label colour.
export type SpinnerTone = Extract<
  UiColorName,
  | 'mutedForeground'
  | 'primaryForeground'
  | 'foreground'
  | 'brandText'
  | 'dangerText'
  | 'faintForeground'
>

export type SpinnerProps = {
  tone?: SpinnerTone
}

/** The 20 pt indeterminate glyph, hidden from screen readers: the text beside it names the wait. */
export function Spinner({ tone = 'mutedForeground' }: SpinnerProps): React.JSX.Element {
  const colors = useUiColors()
  return (
    <MotionView aria-hidden style={[styles.glyph, spinLoop]}>
      <Svg width={SIZE} height={SIZE} viewBox="0 0 20 20" fill="none">
        {SPOKES.map(([d, opacity]) => (
          <Path
            key={d}
            d={d}
            stroke={colors[tone]}
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
            opacity={opacity}
          />
        ))}
      </Svg>
    </MotionView>
  )
}

export type StandaloneSpinnerProps = {
  // What's loading ("Loading workspaces"), never "Loading…" alone.
  label: string
}

/** A spinner on its own, centred in a 44 pt row with the label beside it. */
export function StandaloneSpinner({ label }: StandaloneSpinnerProps): React.JSX.Element {
  return (
    <View accessible role="progressbar" aria-label={label} aria-busy style={styles.row}>
      <Spinner />
      <Text variant="subhead" tone="mutedForeground" numberOfLines={1} style={styles.label}>
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  glyph: { width: SIZE, height: SIZE, flexShrink: 0 },
  row: {
    minHeight: space[11],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[2]
  },
  label: { flexShrink: 1 }
})
