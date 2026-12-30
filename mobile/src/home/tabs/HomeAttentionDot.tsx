import { View } from 'react-native'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const SIZE = 9
const RING = 2

/** Something there waits on you, without saying how much. `ringColor` rings it in the surface it overlaps. */
export function HomeAttentionDot({ ringColor }: { ringColor?: string }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View
      style={[styles.dot, ringColor ? [styles.ringed, { borderColor: ringColor }] : null]}
      testID="home-attention-dot"
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  dot: { width: SIZE, height: SIZE, borderRadius: radii.pill, backgroundColor: colors.countBadge },
  // The ring sits outside the dot, so the fill keeps its size.
  ringed: { width: SIZE + RING * 2, height: SIZE + RING * 2, borderWidth: RING }
}))
