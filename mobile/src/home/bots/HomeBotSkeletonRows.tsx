import { View } from 'react-native'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { HOME_SKELETON_TEST_ID } from '../tabs/home-skeleton-test-id'

/** Quiet stand-ins at the bot rows' real heights and leading shape. */
export function HomeBotSkeletonRows(props: { heights: readonly number[]; revealed: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View
      testID={HOME_SKELETON_TEST_ID}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={!props.revealed && styles.reserved}
    >
      {props.heights.map((height, at) => (
        <View key={at} style={[styles.row, { height }]}>
          <View style={styles.tile} />
          <View style={styles.text}>
            <View style={styles.titleLine}>
              <View style={styles.titleBar} />
            </View>
            <View style={styles.subtitleLine}>
              <View style={styles.subtitleBar} />
            </View>
          </View>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  reserved: { opacity: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  // A bot's round face in its 40 pt lane.
  tile: {
    width: 32,
    height: 32,
    margin: 4,
    borderRadius: 16,
    backgroundColor: colors.translucentFill
  },
  text: { flex: 1 },
  titleLine: { height: type.rowTitle.lineHeight, justifyContent: 'center' },
  subtitleLine: {
    height: type.rowSubtitle.lineHeight,
    marginTop: spacing.xxs,
    justifyContent: 'center'
  },
  titleBar: { width: '60%', height: 12, borderRadius: 6, backgroundColor: colors.translucentFill },
  subtitleBar: {
    width: '40%',
    height: 10,
    borderRadius: 6,
    backgroundColor: colors.translucentFill
  }
}))
