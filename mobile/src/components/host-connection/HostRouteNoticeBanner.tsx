import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { spacing, pressedStyle, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const TARGET = 44
const DISMISS_GLYPH = 16

// Monochrome notice reports vanished target; failure uses one red rule for action refusal without taking screen.
// Announce inserted banners: failure uses alert/assertive, notice uses polite live region (RN has no status role).
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  action,
  onDismiss,
  leading
}: {
  message: string
  /** A mark before the message, e.g. a status dot. */
  leading?: ReactNode
  tone?: 'notice' | 'failure'
  action?: { label: string; onPress: () => void }
  onDismiss?: () => void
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
          style={({ pressed }) => [styles.target, pressed && pressedStyle]}
          onPress={action.onPress}
          accessibilityRole="button"
        >
          <Text style={styles.action}>{action.label}</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={t('components.hostRouteNoticeBanner.dismissNotice', 'Dismiss notice')}
          style={({ pressed }) => [styles.target, styles.dismiss, pressed && pressedStyle]}
        >
          <X size={DISMISS_GLYPH} color={colors.textMuted} />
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
  text: { ...type.footnote, flex: 1, color: colors.textSecondary },
  action: { ...type.buttonCompact, color: colors.textPrimary },
  // 44 pt targets that overhang the band's padding, so the band stays one line tall.
  target: {
    minWidth: TARGET,
    minHeight: TARGET,
    marginVertical: -spacing.sm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  // The ✕ keeps its glyph on the band's right edge.
  dismiss: { marginRight: -(TARGET - DISMISS_GLYPH) / 2 }
}))
