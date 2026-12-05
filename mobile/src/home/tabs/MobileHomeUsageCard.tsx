import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { formatUsageBarValue, usageBarFill } from '../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../accounts/usage/usage-percentage-display-preference'
import {
  getUsageBarState,
  getWindowResetLabel,
  type ProviderKey
} from '../../accounts/usage/usage-selectors'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { ClaudeIcon, OpenAIIcon } from '../../components/icons/AgentIcons'
import { useComposerUsageSheetOpener } from '../../composer-usage/ComposerUsageSheetHost'
import type { AgentUsage } from '../../composer-usage/agent-usage-provider'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOME_EASE_OUT } from './home-tabs'
import type { HomeUsageCard } from './home-usage-cards'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'

export function MobileHomeUsageCard(props: {
  provider: ProviderKey
  card: HomeUsageCard
  separated: boolean
  now: number
  reducedMotion: boolean
  usage: AgentUsage | null
  snapshot: AccountsSnapshot
  onOpenAccounts: () => void
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [pressed, setPressed] = useState(false)
  const { card } = props
  const { open, inlineSheet } = useComposerUsageSheetOpener(props.usage, props.snapshot, false)
  const title =
    card.email == null
      ? t('accounts.screen.default', 'System default')
      : getManagedAccountPrimaryLabel({ email: card.email, displayName: card.displayName })
  // A named card keeps its email on the second line, as desktop rows do.
  const subtitle =
    card.email == null
      ? t('accounts.screen.agentLogin', "Use the agent's own login")
      : title === card.email
        ? card.subtitle
        : [card.email, card.subtitle].filter(Boolean).join(' · ')
  const windows: { key: 'session' | 'weekly'; label: string }[] = [
    { key: 'session', label: t('accounts.screen.sessionWindow', '5h') },
    { key: 'weekly', label: t('accounts.screen.weeklyWindow', '7d') }
  ]
  return (
    <>
      <Pressable
        testID={`home-usage-card-${props.provider}-${card.accountId ?? 'default'}`}
        accessibilityRole="button"
        accessibilityLabel={[title, subtitle, card.active ? t('home.usage.active', 'Active') : null]
          .filter(Boolean)
          .join(', ')}
        accessibilityHint={
          props.usage
            ? t('home.usage.openHistoryHint', 'Opens detailed usage and history')
            : t('home.usage.openComputerAccountsHint', 'Opens this computer’s accounts')
        }
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        onPress={props.usage ? open : props.onOpenAccounts}
      >
        <Animated.View
          style={[
            styles.card,
            props.separated && styles.cardSeparated,
            pressed && styles.cardPressed,
            {
              transform: [{ scale: pressed && !props.reducedMotion ? 0.98 : 1 }],
              transitionProperty: ['transform', 'backgroundColor'],
              transitionDuration: 120
            }
          ]}
        >
          <View style={styles.head}>
            <View style={styles.tile}>
              {props.provider === 'claude' ? (
                <ClaudeIcon size={16} />
              ) : (
                <OpenAIIcon size={16} color={colors.textPrimary} />
              )}
            </View>
            <View style={styles.headText}>
              <Text style={styles.cardTitle} numberOfLines={1}>
                {title}
              </Text>
              {subtitle ? (
                <Text style={styles.cardSubtitle} numberOfLines={1}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            {card.active ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{t('home.usage.active', 'Active')}</Text>
              </View>
            ) : null}
          </View>
          {card.metered
            ? windows.map((window) => (
                <UsageMeter
                  key={window.key}
                  label={window.label}
                  card={card}
                  windowKey={window.key}
                  now={props.now}
                  reducedMotion={props.reducedMotion}
                />
              ))
            : null}
        </Animated.View>
      </Pressable>
      {inlineSheet ? <BottomDrawerModalHost>{inlineSheet}</BottomDrawerModalHost> : null}
    </>
  )
}

function UsageMeter(props: {
  label: string
  card: HomeUsageCard
  windowKey: 'session' | 'weekly'
  now: number
  reducedMotion: boolean
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const usageWindow = props.card.limits?.[props.windowKey] ?? null
  const bar = getUsageBarState(props.card.limits, usageWindow, props.card.fetching)
  const display = useUsagePercentageDisplay()
  const { shown, color } = usageBarFill(bar.usedPercent, bar.unavailable, display, colors)
  const reset = getWindowResetLabel(usageWindow, props.now)
  const width = useSharedValue(props.reducedMotion ? (shown ?? 0) : 0)

  useEffect(() => {
    width.value = props.reducedMotion
      ? (shown ?? 0)
      : withTiming(shown ?? 0, { duration: 450, easing: HOME_EASE_OUT })
  }, [props.reducedMotion, shown, width])

  const fillStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }))
  const value = formatUsageBarValue(bar.unavailable ? null : shown, display, t)

  return (
    <>
      <View
        style={styles.meter}
        accessible
        accessibilityLabel={[props.label, value, reset].filter(Boolean).join(', ')}
      >
        <Text style={styles.meterLabel}>{props.label}</Text>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, { backgroundColor: color }, fillStyle]} />
        </View>
        {bar.loading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} style={styles.meterValue} />
        ) : (
          <Text style={styles.meterValue}>{value}</Text>
        )}
      </View>
      {reset ? (
        <Text style={styles.reset} numberOfLines={1}>
          {reset}
        </Text>
      ) : null}
    </>
  )
}
