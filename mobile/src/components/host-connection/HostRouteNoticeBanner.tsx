import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { radii, spacing, pressedStyle, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const TARGET = 44
const DISMISS_GLYPH = 16
const ACTION_HIT_SLOP = { left: 8, right: 8 }

// Monochrome notice reports vanished target; failure uses one red rule for action refusal without taking screen.
// Announce inserted banners: failure uses alert/assertive, notice uses polite live region (RN has no status role).
export function HostRouteNoticeBanner({
  message,
  tone = 'notice',
  badge,
  badgeAccessibilityLabel,
  action,
  onDismiss,
  leading
}: {
  message: string
  /** A mark before the message, e.g. a status dot. */
  leading?: ReactNode
  /** A compact inverted kind label before the message, e.g. Worker. */
  badge?: string
  /** Fuller screen-reader name when the short badge abbreviates a term (e.g. Orchestration worker). */
  badgeAccessibilityLabel?: string
  tone?: 'notice' | 'failure'
  action?: { label: string; onPress: () => void }
  onDismiss?: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const hasBadge = Boolean(badge)
  return (
    <View
      style={[styles.banner, tone === 'failure' && styles.failure]}
      accessibilityRole={tone === 'failure' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'failure' ? 'assertive' : 'polite'}
    >
      <View style={styles.body}>
        <View style={[styles.content, hasBadge && styles.contentWithBadge]}>
          {leading}
          {hasBadge ? (
            <View
              style={styles.badge}
              accessible
              accessibilityLabel={badgeAccessibilityLabel ?? badge}
              testID="notice-banner-badge"
            >
              <Text style={styles.badgeText}>{badge}</Text>
            </View>
          ) : null}
          <Text style={styles.text}>{message}</Text>
        </View>
        {action ? (
          <Pressable
            style={({ pressed }) => [styles.actionTarget, pressed && pressedStyle]}
            hitSlop={ACTION_HIT_SLOP}
            onPress={action.onPress}
            accessibilityRole="button"
          >
            <Text style={styles.action}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      {onDismiss ? (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel={t('components.hostRouteNoticeBanner.dismissNotice', 'Dismiss notice')}
          style={({ pressed }) => [styles.dismissTarget, pressed && pressedStyle]}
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
  // Wraps the action onto a left-aligned second row on narrow widths or long locales instead of crushing the message.
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%'
  },
  contentWithBadge: {
    alignItems: 'flex-start',
    gap: spacing.sm
  },
  badge: {
    flexShrink: 0,
    marginTop: 1,
    borderRadius: radii.mark,
    backgroundColor: colors.textPrimary,
    paddingHorizontal: spacing.xsm,
    paddingVertical: spacing.xxs,
    justifyContent: 'center'
  },
  badgeText: { ...type.badge, color: colors.bgBase },
  text: { ...type.footnote, flexShrink: 1, color: colors.textSecondary },
  action: { ...type.buttonCompact, color: colors.textPrimary },
  // 44 pt hit areas overhang the band's padding, keeping a single-row banner compact.
  actionTarget: {
    flexShrink: 0,
    minHeight: TARGET,
    marginVertical: -spacing.sm,
    justifyContent: 'center'
  },
  // The ✕ keeps its glyph on the band's right edge.
  dismissTarget: {
    flexShrink: 0,
    minWidth: TARGET,
    minHeight: TARGET,
    marginVertical: -spacing.sm,
    marginRight: -(TARGET - DISMISS_GLYPH) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
