import { View, Text, ActivityIndicator, type StyleProp, type ViewStyle } from 'react-native'
import { spacing, type, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

import {
  clampUsedPercent,
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { useUsagePercentageDisplay } from './usage-percentage-display-preference'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { mobileUsageLimitClock } from '../../bots/mobile-usage-limit-copy'

/** A meter's fill: the shown percent (used or left) and its consumption colour, shared by every usage meter. */
export function usageBarFill(
  usedPercent: number | null,
  unavailable: boolean,
  display: UsagePercentageDisplay,
  colors: MobilePalette
): { shown: number | null; color: string } {
  // Why: round then clamp so bar width, color, and label share one value (desktop parity).
  const used = usedPercent == null ? null : clampUsedPercent(usedPercent)
  // Why: same consumption bands as desktop barColor (green <60, amber <80, red ≥80).
  const color =
    unavailable || used == null
      ? colors.textMuted
      : used >= 80
        ? colors.statusRed
        : used >= 60
          ? colors.statusAmber
          : colors.statusGreen
  // Colour follows consumption either way, so a nearly empty remainder stays red (desktop parity).
  return {
    shown: usedPercent == null ? null : getDisplayedUsagePercentage(usedPercent, display),
    color
  }
}

/** "34%" when counting used, "66% left" when counting what remains, so a bare number stays unambiguous. */
export function formatUsageBarValue(
  shown: number | null,
  display: UsagePercentageDisplay,
  t: Translate
): string {
  if (shown == null) {
    return '—'
  }
  return display === 'remaining'
    ? t('accounts.usage.percentLeft', '{{value}}% left', { value: shown })
    : `${shown}%`
}

/** Words "Reset at 3:40 PM" for the time a limit reset, where its bar and number were. */
export function useResetAtText(now: number): (resetAt: number | null) => string | null {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  return (resetAt) =>
    resetAt === null
      ? null
      : t('accounts.usage.resetAt', 'Reset at {{time}}', {
          time: mobileUsageLimitClock(resetAt, now, locale)
        })
}

// Match desktop/harness consumption meters: fresh empty/green, depleted full/red.
export function UsageBar({
  label,
  usedPercent,
  unavailable,
  loading,
  resetText,
  resetAtText,
  wideLabel = false,
  style
}: {
  label: string
  usedPercent: number | null
  unavailable: boolean
  loading?: boolean
  resetText?: string | null
  /** Takes the bar and number's place once the limit has reset. */
  resetAtText?: string | null
  /** For long pool names: the label sits on its own line above the track. */
  wideLabel?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const display = useUsagePercentageDisplay()
  const { shown, color } = usageBarFill(usedPercent, unavailable, display, colors)
  if (resetAtText) {
    return (
      <View style={[wideLabel ? styles.usageBarStack : styles.usageBarRow, style]}>
        <Text style={styles.usageLabel} numberOfLines={1}>
          {label}
        </Text>
        <Text style={styles.usageResetText}>{resetAtText}</Text>
      </View>
    )
  }
  return (
    <View style={[wideLabel ? styles.usageBarStack : styles.usageBarRow, style]}>
      <Text style={styles.usageLabel} numberOfLines={1}>
        {label}
      </Text>
      <View style={[styles.usageBarBody, !wideLabel && styles.usageBarBodyBeside]}>
        <View style={styles.usageBar}>
          <View style={styles.usageTrack}>
            <View
              style={[
                styles.usageFill,
                {
                  width: `${shown ?? 0}%`,
                  backgroundColor: color
                }
              ]}
            />
          </View>
          {loading ? (
            <ActivityIndicator
              size="small"
              color={colors.textSecondary}
              style={styles.usageSpinner}
            />
          ) : (
            <Text style={styles.usageValue}>
              {formatUsageBarValue(unavailable ? null : shown, display, t)}
            </Text>
          )}
        </View>
        {resetText ? (
          <Text style={styles.usageResetText} numberOfLines={1}>
            {resetText}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  usageBarRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs
  },
  usageBarStack: {
    gap: spacing.xxs
  },
  usageBarBody: {
    gap: spacing.xxs
  },
  usageBarBodyBeside: {
    flex: 1
  },
  usageBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  usageLabel: {
    ...type.meta,
    color: colors.textMuted,
    minWidth: 22
  },
  usageTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    // Not bgRaised: in dark that is the grouped list's own fill, which would hide the track.
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  usageFill: {
    height: '100%',
    borderRadius: 3
  },
  usageValue: {
    ...type.meta,
    color: colors.textSecondary,
    minWidth: 36,
    textAlign: 'right'
  },
  usageSpinner: {
    width: 36
  },
  usageResetText: {
    ...type.meta,
    color: colors.textMuted
  }
}))
