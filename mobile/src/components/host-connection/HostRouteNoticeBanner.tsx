import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { spacing, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// Monochrome notice reports vanished target; failure uses one red rule for action refusal without taking screen.
// Announce inserted banners: failure uses alert/assertive, notice uses polite live region (RN has no status role).
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  action,
  onDismiss,
  leading,
  dismissHitTarget = 'compact'
}: {
  message: string
  /** A mark before the message, e.g. a status dot. */
  leading?: ReactNode
  tone?: 'notice' | 'failure'
  action?: { label: string; onPress: () => void }
  onDismiss?: () => void
  /** `minimum` gives the dismiss control a real 44 × 44 frame instead of relying on hit slop. */
  dismissHitTarget?: 'compact' | 'minimum'
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={[styles.banner, tone === 'failure' && styles.failure]}
      accessibilityRole={tone === 'failure' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'failure' ? 'assertive' : 'polite'}
    >
      {leading}
      <Text style={styles.text}>{message}</Text>
      {action ? (
        <Pressable
          style={({ pressed }) => pressed && pressedStyle}
          onPress={action.onPress}
          accessibilityRole="button"
          hitSlop={spacing.sm}
        >
          <Text style={styles.action}>{action.label}</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={t('components.hostRouteNoticeBanner.dismissNotice', 'Dismiss notice')}
          hitSlop={dismissHitTarget === 'minimum' ? undefined : spacing.sm}
          style={({ pressed }) => [
            dismissHitTarget === 'minimum' ? styles.dismissMinimum : styles.dismiss,
            pressed && pressedStyle
          ]}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.bgPanel,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  failure: { borderBottomColor: colors.statusRed },
  text: { flex: 1, color: colors.textSecondary, fontSize: 13 },
  action: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
    paddingVertical: spacing.xs
  },
  dismiss: { padding: spacing.xs },
  // The frame itself meets the 44 pt minimum; negative margins keep the banner as short as the content allows.
  dismissMinimum: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: -spacing.sm,
    // Keep the X on the compact banners' column; the frame still ends inside the banner.
    marginEnd: -10
  }
}))
