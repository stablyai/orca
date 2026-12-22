import { useEffect } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { formatUsageBarValue, usageBarFill } from '../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../accounts/usage/usage-percentage-display-preference'
import { getUsageBarState, getWindowResetLabel } from '../../accounts/usage/usage-selectors'
import type { ProviderRateLimits, RateLimitWindow } from '../../accounts/accounts-snapshot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_EASE_OUT } from './home-tabs'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'

export function MobileHomeUsageMeter(props: {
  label: string
  limits: ProviderRateLimits | null
  usageWindow: RateLimitWindow | null
  /** Takes the bar and number's place once the limit has reset. */
  resetAtText: string | null
  fetching: boolean
  wide?: boolean
  now: number
  reducedMotion: boolean
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const bar = getUsageBarState(props.limits, props.usageWindow, props.fetching)
  const display = useUsagePercentageDisplay()
  const { shown, color } = usageBarFill(bar.usedPercent, bar.unavailable, display, colors)
  const reset = getWindowResetLabel(props.usageWindow, props.now)
  const width = useSharedValue(props.reducedMotion ? (shown ?? 0) : 0)

  useEffect(() => {
    width.value = props.reducedMotion
      ? (shown ?? 0)
      : withTiming(shown ?? 0, { duration: 450, easing: HOME_EASE_OUT })
  }, [props.reducedMotion, shown, width])

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }))
  const value = formatUsageBarValue(bar.unavailable ? null : shown, display, t)

  if (props.resetAtText) {
    return (
      <View
        style={props.wide ? styles.meterStacked : styles.meter}
        accessible
        accessibilityLabel={`${props.label}, ${props.resetAtText}`}
      >
        <Text style={props.wide ? styles.meterLabelWide : styles.meterLabel} numberOfLines={1}>
          {props.label}
        </Text>
        <Text style={styles.reset}>{props.resetAtText}</Text>
      </View>
    )
  }

  return (
    <View
      style={props.wide ? styles.meterStacked : styles.meter}
      accessible
      accessibilityLabel={[props.label, value, reset].filter(Boolean).join(', ')}
    >
      <Text style={props.wide ? styles.meterLabelWide : styles.meterLabel} numberOfLines={1}>
        {props.label}
      </Text>
      <View style={props.wide ? styles.meterBody : styles.meterBodyBeside}>
        <View style={styles.meterTrackRow}>
          <View style={styles.track}>
            <Animated.View style={[styles.fill, { backgroundColor: color }, fillStyle]} />
          </View>
          {bar.loading ? (
            <ActivityIndicator
              size="small"
              color={colors.textSecondary}
              style={styles.meterValue}
            />
          ) : (
            <Text style={styles.meterValue}>{value}</Text>
          )}
        </View>
        {reset ? (
          <Text style={styles.reset} numberOfLines={1}>
            {reset}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
