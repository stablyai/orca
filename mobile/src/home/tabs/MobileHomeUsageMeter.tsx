import { useEffect } from 'react'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { formatUsageBarValue, usageBarFill } from '../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../accounts/usage/usage-percentage-display-preference'
import { getUsageBarState, getWindowResetLabel } from '../../accounts/usage/usage-selectors'
import type { ProviderRateLimits, RateLimitWindow } from '../../accounts/accounts-snapshot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { HOME_EASE_OUT } from './home-tabs'

export function MobileHomeUsageMeter(props: {
  label: string
  limits: ProviderRateLimits | null
  usageWindow: RateLimitWindow | null
  fetching: boolean
  wide?: boolean
  now: number
  reducedMotion: boolean
}) {
  // The fill's colour is the usage bar's own scale (accounts), read from the domain palette.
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

  return (
    <View
      className={props.wide ? 'mt-1.5 gap-1' : 'mt-1.5 flex-row items-start gap-2.5'}
      accessible
      accessibilityLabel={[props.label, value, reset].filter(Boolean).join(', ')}
    >
      {/* A minimum, not a fixed width: translated window names ("5小时", "7 дн.") must not truncate. */}
      <Text
        variant="footnote"
        tone="muted"
        numberOfLines={1}
        className={props.wide ? undefined : 'min-w-8'}
      >
        {props.label}
      </Text>
      <View className={props.wide ? 'gap-0.5' : 'min-w-0 flex-1 gap-0.5'}>
        <View className="flex-row items-center gap-2.5">
          <View className="h-1 flex-1 flex-row overflow-hidden rounded-full bg-fill">
            <Animated.View style={[{ backgroundColor: color }, fillStyle]} />
          </View>
          {bar.loading ? (
            <View className="min-w-10 items-end">
              <Spinner />
            </View>
          ) : (
            <Text variant="footnote" className="min-w-10 text-right tabular-nums">
              {value}
            </Text>
          )}
        </View>
        {reset ? (
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {reset}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
