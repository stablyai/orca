import { View } from 'react-native'
import { radii } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

/** A theme's background with a foreground dot; blank when the phone does not know the theme's colours. */
export function TerminalThemeSwatch({
  background,
  foreground
}: {
  background?: string
  foreground?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.swatch, background ? { backgroundColor: background } : null]}>
      {foreground ? <View style={[styles.dot, { backgroundColor: foreground }]} /> : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  swatch: {
    width: 18,
    height: 18,
    borderRadius: radii.mark,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center'
  },
  dot: { width: 6, height: 6, borderRadius: radii.pill }
}))
