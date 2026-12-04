import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Animated as ScrollAnimated, Pressable, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { ProviderBalanceRows } from '../../accounts/usage/ProviderBalanceRows'
import { UsageStatusNote } from '../../accounts/usage/UsageStatusNote'
import { hasRenderableUsage } from '../../accounts/usage/usage-selectors'
import { resolveUsageWindowRows } from '../../accounts/usage/usage-window-rows'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useNow } from '../../hooks/use-now'
import type { Translate } from '../../i18n/mobile-i18n'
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
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeStats } from '../MobileHomeStats'
import { selectHomeUsageSections, type HomeUsageCard } from './home-usage-cards'
import { formatUsageUpdated } from './home-usage-updated-label'
import { MobileHomeUsageMeter } from './MobileHomeUsageMeter'
import { useHomeTabComputer, useHomeTabHost } from './MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import { getProviderDisplayName } from '../../../../src/shared/agent-usage/display/usage-provider-windows'

function formatUpdatedLabel(
  updatedAt: number | null,
  now: number,
  t: Translate
): string | undefined {
  return updatedAt == null ? undefined : formatUsageUpdated(updatedAt, now, t)
}

/** The usage widget's tap: which desktop it showed, if any. */
export type UsageRefreshRequest = { id: number; hostId: string | null }

/** Usage: agent account quota on one desktop, after the totals across all of them. */
export function MobileHomeUsageTab(props: {
  active?: boolean
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostStates: Record<string, ConnectionState>
  accountsByHost: Record<string, AccountsSnapshot>
  stats: HomeStatsSummary | null
  bottomInset: number
  /** Bumped when the usage widget opens this tab: shows its desktop, then refreshes once connected. */
  refreshRequest: UsageRefreshRequest
  /** Every paired desktop, connectable or not, so a desktop without credentials yet isn't read as unpaired. */
  pairedHostIds: readonly string[]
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

  // The widget's tap: its desktop is selected once, then refreshed when connected. Picking another
  // desktop cancels it; a desktop since unpaired falls back to refreshing the one shown.
  const handledRefreshRequest = useRef(0)
  const pendingRefresh = useRef<{ hostId: string | null; selected: boolean } | null>(null)
  const pickByUser = useCallback(
    (hostId: string) => {
      pendingRefresh.current = null
      pick(hostId)
    },
    [pick]
  )
  useEffect(() => {
    const request = props.refreshRequest
    if (request.id > handledRefreshRequest.current) {
      handledRefreshRequest.current = request.id
      const paired = request.hostId != null && props.pairedHostIds.includes(request.hostId)
      pendingRefresh.current = { hostId: paired ? request.hostId : null, selected: false }
    }
    const pending = pendingRefresh.current
    if (!pending) {
      return
    }
    if (pending.hostId) {
      if (!props.pairedHostIds.includes(pending.hostId)) {
        pending.hostId = null
      } else if (!pending.selected) {
        // A paired desktop without credentials yet isn't selectable; wait until it is.
        if (!props.hosts.some((candidate) => candidate.id === pending.hostId)) {
          return
        }
        pending.selected = true
        if (host?.id !== pending.hostId) {
          pick(pending.hostId)
          return
        }
      } else if (host?.id !== pending.hostId) {
        return
      }
    }
    if (connected && client) {
      pendingRefresh.current = null
      void refresh()
    }
  }, [
    props.refreshRequest,
    props.pairedHostIds,
    props.hosts,
    host,
    pick,
    connected,
    client,
    refresh
  ])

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
    onPick: pickByUser,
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
        <View key={section.id}>
          <MobileHomeSectionHeading
            title={
              section.id === 'other'
                ? sections.length === 1
                  ? t('home.tabs.agents', 'Agents')
                  : t('accounts.screen.otherAgents', 'Other agents')
                : getProviderDisplayName(section.id)
            }
            first={props.first && index === 0}
            aside={formatUpdatedLabel(section.updatedAt, now, t)}
          />
          <View style={homeListStyles.group}>
            {section.cards.map((card, cardIndex) => (
              <UsageCard
                key={card.key}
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
  const title = !card.managedProvider
    ? getProviderDisplayName(card.provider)
    : card.email == null
      ? t('accounts.screen.default', 'System default')
      : getManagedAccountPrimaryLabel({ email: card.email, displayName: card.displayName })
  // A named card keeps its email on the second line, as desktop rows do; other providers carry their own update time.
  const subtitle = !card.managedProvider
    ? (formatUpdatedLabel(card.updatedAt, props.now, t) ?? null)
    : card.email == null
      ? t('accounts.screen.agentLogin', "Use the agent's own login")
      : title === card.email
        ? card.subtitle
        : [card.email, card.subtitle].filter(Boolean).join(' · ')
  const windows = card.metered
    ? resolveUsageWindowRows(card.limits, t, { showEmptyWindows: card.managedProvider })
    : []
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
            <MobileAgentIcon agentId={card.provider} size={16} />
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
        {windows.map((windowRow) => (
          <MobileHomeUsageMeter
            key={windowRow.key}
            label={windowRow.label}
            limits={card.limits}
            usageWindow={windowRow.window}
            fetching={card.fetching}
            wide={windowRow.wide}
            now={props.now}
            reducedMotion={props.reducedMotion}
          />
        ))}
        {windows.length === 0 && card.limits?.prepaidBalance ? (
          <ProviderBalanceRows balance={card.limits.prepaidBalance} />
        ) : null}
        {/* As on Accounts: a System default with no reading shows no error, only its hint. */}
        {card.limits?.error && (card.metered || !card.managedProvider) ? (
          <View style={styles.statusNote}>
            <UsageStatusNote limits={card.limits} />
          </View>
        ) : null}
      </Animated.View>
    </Pressable>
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
