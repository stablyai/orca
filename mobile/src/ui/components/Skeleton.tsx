import { Fragment } from 'react'
import { View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { pulseLoop } from '../motion/loop-motion'
import { radius, space } from '../theme/tokens'
import { textVariants } from '../theme/typography'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'

const TILE_SIZE = space[10]
const ROW_PADDING_X = space[4]
const ROW_GAP = space[3]
const SEPARATOR_HEIGHT = 0.5

export type SkeletonListProps = {
  rows: number
  // Names what's loading, for screen readers.
  label: string
  // Pulses while motion is allowed; static by default and under Reduce Motion.
  animated?: boolean
}

/**
 * Placeholder two-line rows with the real row's anatomy and 66 pt height (bars sit in the 22 / 20
 * line boxes), so nothing shifts when content arrives.
 */
export function SkeletonList({
  rows,
  label,
  animated = false
}: SkeletonListProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  const pulse = animated && !reduceMotion
  return (
    <View accessible role="progressbar" aria-label={label} aria-busy>
      {Array.from({ length: rows }, (_, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <View style={styles.separatorInset}>
              <View style={styles.separator} />
            </View>
          ) : null}
          <MotionView style={[styles.row, pulse ? pulseLoop : null]}>
            <View style={styles.tile} />
            <View style={styles.lines}>
              <View style={styles.titleLine}>
                <View style={styles.titleBar} />
              </View>
              <View style={styles.subtitleLine}>
                <View style={styles.subtitleBar} />
              </View>
            </View>
          </MotionView>
        </Fragment>
      ))}
    </View>
  )
}

const sheet = uiStyleSheet(({ colors }) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: ROW_GAP,
    paddingVertical: space[3],
    paddingHorizontal: ROW_PADDING_X
  },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radius.md,
    backgroundColor: colors.fill
  },
  lines: { flex: 1 },
  titleLine: { height: textVariants.body.lineHeight, justifyContent: 'center' },
  titleBar: { width: '60%', height: 12, borderRadius: radius.sm, backgroundColor: colors.fill },
  subtitleLine: { height: textVariants.subhead.lineHeight, justifyContent: 'center' },
  subtitleBar: { width: '40%', height: 10, borderRadius: radius.sm, backgroundColor: colors.fill },
  separatorInset: { paddingLeft: ROW_PADDING_X + TILE_SIZE + ROW_GAP },
  separator: { height: SEPARATOR_HEIGHT, backgroundColor: colors.separator }
}))
