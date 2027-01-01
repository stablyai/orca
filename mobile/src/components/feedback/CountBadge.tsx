import { Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useCappedType } from '../../theme/use-capped-type'

const SIZE = 18
const RING = 2
/** Past this the pill turns into a tall oval and covers the icon it sits on. */
const MAX_TEXT_SCALE = 1.1

/**
 * What needs you, counted: a red pill with white figures; nothing at 0.
 * `ringColor` rings it in the surface it overlaps, as on a tab icon's corner.
 */
export function CountBadge({
  count,
  ringColor,
  quiet = false,
  style
}: {
  count: number
  ringColor?: string
  /** Things of yours that wait, not something that needs you: grey. */
  quiet?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const styles = useThemedStyles(stylesSheet)
  const figures = useCappedType(type.countBadge, MAX_TEXT_SCALE)
  if (count <= 0) {
    return null
  }
  return (
    <View
      style={[
        styles.badge,
        quiet && styles.quiet,
        ringColor ? [styles.ringed, { borderColor: ringColor }] : null,
        style
      ]}
    >
      <Text numberOfLines={1} style={[styles.text, quiet && styles.quietText, figures]}>
        {count > 99 ? '99+' : count}
      </Text>
    </View>
  )
}

// minHeight, not height, so large text grows the pill instead of clipping it.
const stylesSheet = themedStyleSheet((colors) => ({
  badge: {
    minWidth: SIZE,
    minHeight: SIZE,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.countBadge
  },
  // The ring sits outside the 18 pt pill, so the fill keeps its size.
  ringed: {
    minWidth: SIZE + RING * 2,
    minHeight: SIZE + RING * 2,
    borderWidth: RING
  },
  text: { color: colors.onCountBadge },
  quiet: { backgroundColor: colors.answerCardRow },
  quietText: { color: colors.textPrimary }
}))
