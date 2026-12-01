import { Check } from 'lucide-react-native'
import { memo, useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { formatUsageBarValue, usageBarFill } from '../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../accounts/usage/usage-percentage-display-preference'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatResetDuration } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-reset-format'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import type { HomeUsageCard } from './home-usage-cards'
import { usageWindowCell, type UsageWindowKey } from './home-usage-rows'
import { HOME_EASE_OUT } from './home-tabs'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'

/** The row's one line of name: a saved display name, else the email; the agent's own login reads System default. */
export function usageCardLabel(card: HomeUsageCard, t: Translate): string {
  return card.email == null
    ? t('accounts.screen.default', 'System default')
    : getManagedAccountPrimaryLabel({ email: card.email, displayName: card.displayName })
}

/** "2h 14m" until the 5h window resets, or "Resetting" once it's due; null when the host sent no reset time. */
function sessionReset(
  card: HomeUsageCard,
  now: number,
  t: Translate
): { shown: string; spoken: string } | null {
  const resetsAt = card.metered ? card.limits?.session?.resetsAt : null
  if (resetsAt == null) {
    return null
  }
  const duration = formatResetDuration(resetsAt - now)
  if (duration === 'now') {
    const resetting = t('home.usage.resettingNow', 'Resetting')
    return { shown: resetting, spoken: resetting }
  }
  return {
    shown: duration,
    spoken: t('home.usage.resetsIn', 'resets in {{time}}', { time: duration })
  }
}

/**
 * One login: a check when it's active, its name with the 5h reset, then a thin 5h bar over a thinner 7d bar,
 * labelled in the check column. A window without a reading shows a dash instead of an empty bar.
 */
export const UsageAccountRow = memo(function UsageAccountRow(props: {
  card: HomeUsageCard
  now: number
  reducedMotion: boolean
  onPress?: () => void
  accessibilityHint?: string
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const display = useUsagePercentageDisplay()
  const [pressed, setPressed] = useState(false)
  const { card } = props
  const name = usageCardLabel(card, t)
  const reset = sessionReset(card, props.now, t)
  const windows: { key: UsageWindowKey; label: string }[] = [
    { key: 'session', label: t('accounts.screen.sessionWindow', '5h') },
    { key: 'weekly', label: t('accounts.screen.weeklyWindow', '7d') }
  ]
  const spoken = windows.map(({ key, label }) => {
    const cell = usageWindowCell(card, key)
    const value =
      cell.kind === 'value'
        ? formatUsageBarValue(
            usageBarFill(cell.usedPercent, false, display, colors).shown,
            display,
            t
          )
        : cell.kind === 'loading'
          ? t('home.usage.loading', 'Loading')
          : t('home.usage.noData', 'No data')
    return `${label} ${value}`
  })
  const accessibilityLabel = [
    name,
    // A named row keeps the email it stands for, for VoiceOver.
    card.email != null && card.email !== name ? card.email : null,
    card.active ? t('home.usage.active', 'Active') : null,
    spoken[0],
    reset?.spoken,
    spoken[1]
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <Pressable
      accessibilityRole={props.onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      disabled={!props.onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={props.onPress}
      style={[styles.row, pressed && styles.rowPressed]}
    >
      <View style={styles.head}>
        <View style={styles.leading}>
          {card.active ? <Check size={17} strokeWidth={2.4} color={colors.accentBlue} /> : null}
        </View>
        <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
          {name}
        </Text>
        {reset ? (
          <Text style={styles.reset} numberOfLines={1}>
            {reset.shown}
          </Text>
        ) : null}
      </View>
      {windows.map((window) => (
        <UsageWindowMeter
          key={window.key}
          label={window.label}
          card={card}
          windowKey={window.key}
          reducedMotion={props.reducedMotion}
        />
      ))}
    </Pressable>
  )
})

function UsageWindowMeter(props: {
  label: string
  card: HomeUsageCard
  windowKey: UsageWindowKey
  reducedMotion: boolean
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const display = useUsagePercentageDisplay()
  const cell = usageWindowCell(props.card, props.windowKey)
  const weekly = props.windowKey === 'weekly'
  const { shown, color } = usageBarFill(
    cell.kind === 'value' ? cell.usedPercent : null,
    cell.kind === 'missing',
    display,
    colors
  )
  // "66% left" is wider than "42%"; one width for the column keeps every bar's right end in line.
  const valueColumn = [styles.meterColumn, display === 'remaining' && styles.meterColumnRemaining]

  return (
    <View style={styles.meter} importantForAccessibility="no-hide-descendants">
      <View style={styles.meterLeading}>
        <Text style={styles.meterLabel} numberOfLines={1}>
          {props.label}
        </Text>
      </View>
      {cell.kind === 'missing' ? (
        <View style={styles.trackGap} />
      ) : (
        <View style={[styles.track, weekly && styles.trackWeekly]}>
          {cell.kind === 'value' ? (
            <UsageWindowFill
              percent={shown ?? 0}
              color={color}
              reducedMotion={props.reducedMotion}
            />
          ) : null}
        </View>
      )}
      {cell.kind === 'loading' ? (
        <View style={[valueColumn, styles.meterSpinner]}>
          <ActivityIndicator
            size="small"
            color={colors.textSecondary}
            style={styles.meterSpinnerGlyph}
          />
        </View>
      ) : (
        <Text
          style={[
            valueColumn,
            styles.meterValue,
            (weekly || cell.kind === 'missing') && styles.meterValueMuted
          ]}
          numberOfLines={1}
        >
          {formatUsageBarValue(cell.kind === 'value' ? shown : null, display, t)}
        </Text>
      )}
    </View>
  )
}

// Mounted only for a window with a reading, so a dash or a spinner costs no animation.
function UsageWindowFill(props: { percent: number; color: string; reducedMotion: boolean }) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const width = useSharedValue(props.reducedMotion ? props.percent : 0)

  useEffect(() => {
    width.value = props.reducedMotion
      ? props.percent
      : withTiming(props.percent, { duration: 450, easing: HOME_EASE_OUT })
    return () => cancelAnimation(width)
  }, [props.reducedMotion, props.percent, width])

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }))
  return <Animated.View style={[styles.fill, { backgroundColor: props.color }, fillStyle]} />
}
