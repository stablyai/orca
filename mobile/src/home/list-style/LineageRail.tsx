import { useId } from 'react'
import { View } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { LIST_LEADING_SLOT } from '../../components/list/ListRow'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const RAIL_WIDTH = 1
// One lineage step puts a child's state under its parent's name.
export const LINEAGE_STEP = LIST_LEADING_SLOT + spacing.md

/** The faint line from a parent down its children, under the parent's state; the last child fades it out. */
export function LineageRail(props: {
  depth: number
  indent?: number
  fades: boolean
  top?: number
  /** Where the line runs, when the parent's lead isn't a state lane (a bot folder's tile). */
  center?: number
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const gradientId = `rail-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const left =
    Math.round(
      props.center ??
        spacing.lg + (props.indent ?? 0) + (props.depth - 1) * LINEAGE_STEP + LIST_LEADING_SLOT / 2
    ) -
    RAIL_WIDTH / 2
  return (
    // Each row's piece overlaps the next by a hair so fractional row heights leave no seam.
    <View pointerEvents="none" style={[styles.rail, { left, top: props.top ?? -0.5 }]}>
      {props.fades ? (
        <Svg width={RAIL_WIDTH} height="100%">
          <Defs>
            <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={colors.lineageRail} stopOpacity={1} />
              <Stop offset="1" stopColor={colors.lineageRail} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width={RAIL_WIDTH} height="100%" fill={`url(#${gradientId})`} />
        </Svg>
      ) : (
        <View style={styles.railSolid} />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  rail: { position: 'absolute', bottom: -0.5, width: RAIL_WIDTH },
  railSolid: { flex: 1, backgroundColor: colors.lineageRail }
}))
