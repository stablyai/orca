import { Fragment } from 'react'
import { StyleSheet, View } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { createPulseLoop } from '../../ui/motion/loop-motion'
import { homeListStylesSheet } from '../home-list-styles'
import { HOME_SKELETON_TEST_ID } from './home-skeleton-test-id'

const FEED_PULSE = createPulseLoop({ duration: 1200, minOpacity: 0.55 })
// Bots' dividers start at the title, past the 32 pt picture; agent and computer rows at their text.
const BOT_DIVIDER_INSET = spacing.lg + 32 + spacing.md

/**
 * Quiet stand-ins at each section's real row heights and leading shapes: a picture tile for bots, a
 * state dot for agents, a connection dot for computers. Hairlines sit where the real rows put theirs.
 */
export function FeedSkeletonRows(props: {
  kind: 'bots' | 'active' | 'computers'
  heights: readonly number[]
  /** Draws its own card: no real row shares it. */
  card?: boolean
  /** No hairlines, as in the Bots tab and a computer's workspaces. */
  plain?: boolean
  revealed: boolean
  pulse: boolean
}) {
  const styles = useThemedStyles(skeletonSheet)
  const listStyles = useThemedStyles(homeListStylesSheet)
  const reduceMotion = useReduceMotion()
  if (props.heights.length === 0) {
    return null
  }
  const { kind } = props
  return (
    <MotionView
      testID={HOME_SKELETON_TEST_ID}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        props.card && listStyles.group,
        !props.revealed ? styles.reserved : props.pulse && !reduceMotion ? FEED_PULSE : null
      ]}
    >
      {props.heights.map((height, at) => (
        <Fragment key={at}>
          {kind === 'active' && !props.plain && (at > 0 || !props.card) ? (
            <View style={listStyles.separator} />
          ) : null}
          <View style={[kind === 'bots' ? styles.botRow : styles.row, { height }]}>
            {kind === 'bots' && !props.plain && (at > 0 || !props.card) ? (
              <View style={styles.botDivider} />
            ) : null}
            {kind === 'bots' ? (
              <View style={styles.tile} />
            ) : (
              <View style={listStyles.status}>
                <View style={kind === 'active' ? styles.stateDot : styles.connectionDot} />
              </View>
            )}
            <View style={kind === 'bots' ? styles.botText : styles.text}>
              <View style={styles.titleLine}>
                <View style={styles.titleBar} />
              </View>
              <View style={[styles.subtitleLine, kind === 'active' && styles.activeSubtitle]}>
                <View style={styles.subtitleBar} />
              </View>
            </View>
          </View>
          {kind === 'computers' ? <View style={listStyles.separator} /> : null}
        </Fragment>
      ))}
    </MotionView>
  )
}

const skeletonSheet = themedStyleSheet((colors) => ({
  reserved: { opacity: 0 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingLeft: spacing.lg },
  botRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  botDivider: {
    position: 'absolute',
    top: 0,
    right: spacing.lg,
    left: BOT_DIVIDER_INSET,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  // A bot's round face in its 40 pt lane.
  tile: {
    width: 32,
    height: 32,
    margin: 4,
    borderRadius: 16,
    backgroundColor: colors.translucentFill
  },
  // A 12 pt agent state or 8 pt connection dot.
  stateDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.translucentFill },
  connectionDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.translucentFill },
  text: { flex: 1, paddingTop: 9 },
  botText: { flex: 1 },
  titleLine: { height: type.rowTitle.lineHeight, justifyContent: 'center' },
  subtitleLine: {
    height: type.rowSubtitle.lineHeight,
    marginTop: spacing.xxs,
    justifyContent: 'center'
  },
  activeSubtitle: { marginTop: 3 },
  titleBar: { width: '60%', height: 12, borderRadius: 6, backgroundColor: colors.translucentFill },
  subtitleBar: {
    width: '40%',
    height: 10,
    borderRadius: 6,
    backgroundColor: colors.translucentFill
  }
}))
