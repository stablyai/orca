import { View } from 'react-native'
import { UserRound } from 'lucide-react-native'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The owner's mark, a circle the size of the bots' pictures beside it. */
export function MobileOwnerAvatar({ size }: { size: number }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.face, { width: size, height: size }]}>
      <UserRound size={Math.round(size * 0.6)} color={colors.textSecondary} strokeWidth={2.2} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  face: {
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
