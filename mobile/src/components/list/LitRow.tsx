import { StyleSheet, View } from 'react-native'
import { radii, spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Behind the row whose screen stands beside its list. `onGroup`: the rows stand on a grey group, which has the usual fill's colour. The row itself says so with `aria-current`. */
export function LitRow({ onGroup = false }: { onGroup?: boolean }) {
  const colors = useMobileColors()
  const backgroundColor = onGroup ? colors.translucentFill : colors.bgRaised
  return <View pointerEvents="none" style={[styles.lit, { backgroundColor }]} />
}

const styles = StyleSheet.create({
  lit: {
    ...StyleSheet.absoluteFill,
    marginHorizontal: spacing.sm,
    borderRadius: radii.control,
    borderCurve: 'continuous'
  }
})
