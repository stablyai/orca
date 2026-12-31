import { StyleSheet, View } from 'react-native'
import { radii, spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Behind the row whose screen stands beside its list. */
export function LitRow() {
  const colors = useMobileColors()
  return <View pointerEvents="none" style={[styles.lit, { backgroundColor: colors.bgRaised }]} />
}

const styles = StyleSheet.create({
  lit: {
    ...StyleSheet.absoluteFill,
    marginHorizontal: spacing.sm,
    borderRadius: radii.control,
    borderCurve: 'continuous'
  }
})
