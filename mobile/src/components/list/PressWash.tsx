import { StyleSheet, View } from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

// An opaque row (a swipe action waits behind it) shows its press as a translucent layer over it.
export function PressWash() {
  const styles = useThemedStyles(stylesSheet)
  return <View pointerEvents="none" style={styles.wash} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  wash: { ...StyleSheet.absoluteFill, backgroundColor: colors.translucentFill }
}))
