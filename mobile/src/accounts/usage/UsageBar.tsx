import { View, Text, ActivityIndicator, type StyleProp, type ViewStyle } from 'react-native'
import { spacing, type, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { cssTransition, MotionView } from '../../components/motion/css-transition'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'

import {
  getDisplayedUsagePercentage,
  getUsageHealthTone,
  type UsagePercentageDisplay
} from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { useUsagePercentageDisplay } from './usage-percentage-display-preference'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

const FILL_MS = 300

/** A meter's fill: the shown percent (used or left) and its consumption colour, shared by every usage meter. */
export function usageBarFill(
  usedPercent: number | null,
  unavailable: boolean,
  display: UsagePercentageDisplay,
  colors: MobilePalette
): { shown: number | null; color: string } {
  const tone = unavailable || usedPercent == null ? null : getUsageHealthTone(usedPercent)
  const color =
    tone == null
      ? colors.textMuted
      : tone === 'urgent'
        ? colors.statusRed
        : tone === 'warning'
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

// Match desktop/harness consumption meters: fresh empty/green, depleted full/red.
export function UsageBar({
  label,
  usedPercent,
  unavailable,
  loading,
  earlier = false,
  resetText,
  wideLabel = false,
  style
}: {
  label: string
  usedPercent: number | null
  unavailable: boolean
  loading?: boolean
  /** Not the current reading: the fill keeps its length and loses its colour. */
  earlier?: boolean
  resetText?: string | null
  /** For long pool names: the label sits on its own line above the track. */
  wideLabel?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const display = useUsagePercentageDisplay()
  const { shown, color } = usageBarFill(usedPercent, unavailable, display, colors)
  return (
    <View style={[wideLabel ? styles.usageBarStack : styles.usageBarRow, style]}>
      <Text style={styles.usageLabel} numberOfLines={1}>
        {label}
      </Text>
      <View style={[styles.usageBarBody, !wideLabel && styles.usageBarBodyBeside]}>
        <View style={styles.usageBar}>
          <View style={styles.usageTrack}>
            <MotionView
              // A first reading is drawn in place; only a change to one moves.
              key={shown === null ? 'unread' : 'read'}
              style={[
                styles.usageFill,
                {
                  transform: [{ translateX: `${(shown ?? 0) - 100}%` }],
                  backgroundColor: earlier ? colors.textMuted : color
                },
                cssTransition(
                  ['transform', 'backgroundColor'],
                  reduceMotion ? 0 : FILL_MS,
                  EASE_OUT
                )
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
  // Full width and slid left by what is missing, so its end stays round as it moves.
  usageFill: {
    width: '100%',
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
