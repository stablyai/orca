import { Image, Pressable, View } from 'react-native'
import { Image as ImageIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { pressedStyle, radii } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

export function MobileNativeChatImageThumbnail({
  uri,
  label,
  size,
  onPress,
  onLongPress,
  children
}: {
  uri?: string
  label: string
  size: number
  onPress?: () => void
  onLongPress?: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const image = uri ? (
    <Image source={{ uri }} style={styles.image} resizeMode="cover" />
  ) : (
    <ImageIcon size={17} color={colors.textSecondary} strokeWidth={2} />
  )
  return (
    <View style={[styles.tile, { width: size, height: size }]}>
      {onPress ? (
        <Pressable
          style={({ pressed }) => [styles.target, pressed && pressedStyle]}
          onPress={onPress}
          onLongPress={onLongPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t('chat.nativeChatProse.openImageHint', 'Opens the image full size')}
        >
          {image}
        </Pressable>
      ) : (
        <View style={styles.target} accessible accessibilityRole="image" accessibilityLabel={label}>
          {image}
        </View>
      )}
      {children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  tile: {
    borderRadius: radii.control,
    backgroundColor: colors.composerControl
  },
  target: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  image: {
    width: '100%',
    height: '100%',
    borderRadius: radii.control
  }
}))
