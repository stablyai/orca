import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Animated as ScrollAnimated, Pressable, Text, View } from 'react-native'
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { formatUsageBarValue, usageBarFill } from '../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../accounts/usage/usage-percentage-display-preference'
import {
  getUsageBarState,
  getWindowResetLabel,
  hasRenderableUsage,
  type ProviderKey
} from '../../accounts/usage/usage-selectors'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ClaudeIcon, OpenAIIcon } from '../../components/icons/AgentIcons'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { HomeStatsSummary } from '../../stats/home-stats-total'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeStats } from '../MobileHomeStats'
import { HOME_EASE_OUT } from './home-tabs'
import { selectHomeUsageSections, type HomeUsageCard } from './home-usage-cards'
import { useHomeTabComputer, useHomeTabHost } from './MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'

const PROVIDER_TITLES: Record<ProviderKey, string> = { claude: 'Claude Code', codex: 'Codex' }

/** Usage: agent account quota on one desktop, after the totals across all of them. */
export function MobileHomeUsageTab(props: {
  active?: boolean
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostStates: Record<string, ConnectionState>
  accountsByHost: Record<string, AccountsSnapshot>
  stats: HomeStatsSummary | null
  bottomInset: number
  onOpenAccounts: (hostId: string) => void
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { host, pick } = useHomeTabHost(props.hosts, props.connectedHosts)
  const { client } = useHostClient(host?.id)
  const connected = host != null && props.hostStates[host.id] === 'connected'
  const [refreshingHostId, setRefreshingHostId] = useState<string | null>(null)
  const refreshing = host != null && refreshingHostId === host.id
  const snapshot = host ? (props.accountsByHost[host.id] ?? null) : null

  // Why: the host pushes the refreshed usage over accounts.subscribe too, so the reply goes unread.
  const refresh = useCallback(async () => {
    if (!client || !host || refreshing) {
      return
    }
    setRefreshingHostId(host.id)
    try {
      const displayedAccounts = snapshot
        ? (['claude', 'codex'] as const).filter((provider) =>
            hasRenderableUsage(snapshot, provider)
          )
        : []
      await client.sendRequest('accounts.list', { refreshUsage: true, displayedAccounts })
    } catch {
      // A failed refresh leaves the streamed usage on screen.
    } finally {
      setRefreshingHostId((current) => (current === host.id ? null : current))
    }
  }, [client, host, refreshing, snapshot])

  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.usage', 'Usage')
  const hostTitle = useHostDisplay(host).title
  const computerOptions = useMemo(() => hostPickerOptions([...props.hosts]), [props.hosts])
  const { computer, picker } = useHomeTabComputer({
    label: hostTitle,
    state: host ? (props.hostStates[host.id] ?? 'disconnected') : null,
    pickerTitle: t('home.usage.showUsageFor', 'Show usage for'),
    options: computerOptions,
    selected: host?.id ?? '',
    onPick: pick,
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: hostTitle
    })
  })
  // A wait shorter than the spinner delay shows nothing, so a quick refresh never flashes.
  const showSpinner = useShownAfter(refreshing, MOTION_ROLES.contentSwap.spinnerDelayMs)

  return (
    <View style={styles.screen}>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        computer={host ? computer : null}
        trailing={
          host ? (
            <NavBarButton
              icon={showSpinner ? RefreshSpinner : RefreshCw}
              busy={refreshing}
              disabled={!connected || !client}
              accessibilityLabel={t('home.usage.refresh', 'Refresh usage')}
              onPress={() => void refresh()}
            />
          ) : undefined
        }
      />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[
          { paddingBottom: spacing.xl + props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
      >
        <MobileHomeTabTitle title={title} tabTitle={tabTitle} computer={host ? computer : null} />
        <View style={styles.content}>
          {props.stats ? <MobileHomeStats stats={props.stats} first /> : null}
          {host ? (
            <HostUsage
              active={props.active !== false}
              host={host}
              connected={connected}
              snapshot={snapshot}
              first={!props.stats}
              onOpenAccounts={props.onOpenAccounts}
            />
          ) : (
            <UsageEmpty
              message={t('home.usage.pairComputer', 'Pair a computer to see agent account usage.')}
            />
          )}
        </View>
      </ScrollAnimated.ScrollView>
      {picker}
    </View>
  )
}

function RefreshSpinner({ size, color }: { size?: number; color?: string }) {
  const colors = useMobileColors()
  return <LoadingSpinner size={size ?? 18} color={color ?? colors.textPrimary} />
}

/** `active`, once it has stayed true for `delayMs`. */
function useShownAfter(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return undefined
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs])
  return active && shown
}

function HostUsage(props: {
  active: boolean
  host: HostProfile
  connected: boolean
  snapshot: AccountsSnapshot | null
  first: boolean
  onOpenAccounts: (hostId: string) => void
}) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const reducedMotion = useReduceMotion()
  const desktop = useHostDisplay(props.host).title
  // Why: the reset countdowns and "Updated" note only flip on minute boundaries; pause while hidden.
  const now = useNow(60_000, props.connected && props.active)
  // The tab's first desktop appears in place; only a switch to another one fades in.
  const [initialHostId] = useState(props.host.id)

  if (!props.connected) {
    return (
      <UsageEmpty
        message={t('home.usage.connectDesktop', 'Connect {{desktop}} to see agent account usage.', {
          desktop
        })}
      />
    )
  }
  if (!props.snapshot) {
    return (
      <MobileStateView loading title={t('accounts.screen.loadingAccounts', 'Loading accounts…')} />
    )
  }
  const sections = selectHomeUsageSections(props.snapshot)
  if (sections.length === 0) {
    return (
      <UsageEmpty
        message={t(
          'home.usage.addAccountsOnComputer',
          'Add accounts in Orca on your computer, in Settings → Accounts.'
        )}
      />
    )
  }
  return (
    <Animated.View
      key={props.host.id}
      entering={reducedMotion || props.host.id === initialHostId ? undefined : FadeIn.duration(180)}
    >
      {sections.map((section, index) => (
        <View key={section.provider}>
          <MobileHomeSectionHeading
            title={PROVIDER_TITLES[section.provider]}
            first={props.first && index === 0}
            aside={
              section.updatedAt == null
                ? undefined
                : now - section.updatedAt < 60_000
                  ? t('home.usage.updatedJustNow', 'Updated just now')
                  : t('home.usage.updatedAgo', 'Updated {{time}} ago', {
                      time: formatTimeAgo(section.updatedAt, now, t)
                    })
            }
          />
          <View style={homeListStyles.group}>
            {section.cards.map((card, cardIndex) => (
              <UsageCard
                key={card.accountId ?? 'default'}
                provider={section.provider}
                card={card}
                separated={cardIndex > 0}
                now={now}
                reducedMotion={reducedMotion}
                onPress={() => props.onOpenAccounts(props.host.id)}
              />
            ))}
          </View>
        </View>
      ))}
    </Animated.View>
  )
}

function UsageCard(props: {
  provider: ProviderKey
  card: HomeUsageCard
  separated: boolean
  now: number
  reducedMotion: boolean
  onPress: () => void
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [pressed, setPressed] = useState(false)
  const { card } = props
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
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle, card.active ? t('home.usage.active', 'Active') : null]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={t('home.usage.openComputerAccountsHint', 'Opens this computer’s accounts')}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={props.onPress}
    >
      <Animated.View
        style={[
          styles.card,
          props.separated && styles.cardSeparated,
          pressFeedbackStyle('surface', pressed, {
            fill: colors.translucentFill,
            reduceMotion: props.reducedMotion
          })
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

function UsageEmpty(props: { message: string }) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={Gauge}
      title={t('home.usage.emptyTitle', 'No usage yet')}
      message={props.message}
    />
  )
}
