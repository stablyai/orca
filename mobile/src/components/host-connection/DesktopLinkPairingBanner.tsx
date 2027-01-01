import { Pressable, Text, View } from 'react-native'
import { pressedStyle, spacing, radii, type } from '../../theme/mobile-theme'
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
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginVertical: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.group,
    backgroundColor: colors.translucentFill
  },
  text: { ...type.rowSubtitle, color: colors.statusRed },
  actions: {
    flexDirection: 'row',
    gap: spacing.lg
  },
  action: {
    paddingVertical: spacing.xs
  },
  actionText: { ...type.button, fontSize: 15, color: colors.accentBlue }
}))
