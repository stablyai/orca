import { Pressable, Text, View } from 'react-native'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useDesktopLinkPairingCopy } from './desktop-link-pairing-copy'

/** A phone paired with a desktop link stays connected, but its host shows it no chats until it pairs again. */
export function DesktopLinkPairingBanner({ onRepair }: { onRepair: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const copy = useDesktopLinkPairingCopy()
  return (
    <View style={styles.banner}>
      <Text style={styles.text}>{copy.message}</Text>
      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [styles.action, pressed && pressedStyle]}
          onPress={onRepair}
          accessibilityRole="button"
        >
          <Text style={styles.actionText}>{copy.repair}</Text>
        </Pressable>
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  banner: {
    backgroundColor: colors.bgPanel,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  text: {
    color: colors.statusRed,
    fontSize: 13,
    marginBottom: spacing.sm
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.lg
  },
  action: {
    paddingVertical: spacing.xs
  },
  actionText: {
    color: colors.accentBlue,
    fontSize: 13,
    fontWeight: '600'
  }
}))
