import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Animated as ScrollAnimated, Pressable, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { ProviderBalanceRows } from '../../accounts/usage/ProviderBalanceRows'
import { UsageStatusNote } from '../../accounts/usage/UsageStatusNote'
import { hasRenderableUsage } from '../../accounts/usage/usage-selectors'
import { resolveUsageWindowRows } from '../../accounts/usage/usage-window-rows'
import { MOBILE_RELAY_USAGE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { decodeHostStatusReply, readHostStatusReply } from '../../query/host-status-query'
import {
  relaysToServers,
  rpcClientForExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useRelayHosts } from '../../worktree/execution-hosts/relay-hosts-feed'
import { decodeAccountsSnapshot, type AccountsSnapshot } from '../../accounts/accounts-snapshot'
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
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeStats } from '../MobileHomeStats'
import { selectHomeUsageSections, type HomeUsageCard } from './home-usage-cards'
import { MobileHomeUsageMeter } from './MobileHomeUsageMeter'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { useHomeTabHost } from './home-tab-host'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import { getProviderDisplayName } from '../../../../src/shared/agent-usage/display/usage-provider-windows'

function formatUpdatedLabel(
  updatedAt: number | null,
  now: number,
  t: Translate
): string | undefined {
  if (updatedAt == null) {
    return undefined
  }
  return now - updatedAt < 60_000
    ? t('home.usage.updatedJustNow', 'Updated just now')
    : t('home.usage.updatedAgo', 'Updated {{time}} ago', {
        time: formatTimeAgo(updatedAt, now, t)
      })
}

/** Usage: agent account quota on one desktop, after the totals across all of them. */
export function MobileHomeUsageTab(props: {
  active?: boolean
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostCatalog: readonly HostCatalogEntry[]
  hostCatalogLoaded: boolean
  hostCatalogAuthoritative: boolean
  hostStates: Record<string, ConnectionState>
  accountsByHost: Record<string, AccountsSnapshot>
  stats: HomeStatsSummary | null
  bottomInset: number
  onOpenAccounts: (hostId: string) => void
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { host, loading, pick } = useHomeTabHost('usage', {
    hosts: props.hosts,
    preferred: props.connectedHosts,
    catalog: props.hostCatalog,
    catalogLoaded: props.hostCatalogLoaded,
    catalogAuthoritative: props.hostCatalogAuthoritative
  })
  const { client } = useHostClient(host?.id, { passive: true })
  const connected = host != null && props.hostStates[host.id] === 'connected'
  const [selection, select] = useState<{ desktop: string; server: string; label: string } | null>(
    null
  )
  const remote = selection && selection.desktop === host?.id ? selection : null
  const activeClient = props.active !== false && connected ? client : null
  const epoch = activeClient?.getLastConnectedAt()
  const [gate, setGate] = useState<{
    client: typeof client
    epoch: typeof epoch
    caps: readonly string[]
  } | null>(null)
  useEffect(() => {
    if (!activeClient) return
    let current = true
    void readHostStatusReply(activeClient)
      .then((reply) => {
        const caps = decodeHostStatusReply(reply)?.status?.capabilities ?? []
        if (
          current &&
          relaysToServers(activeClient, caps) &&
          caps.includes(MOBILE_RELAY_USAGE_RUNTIME_CAPABILITY)
        ) {
          setGate({ client: activeClient, epoch, caps })
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [activeClient, epoch])
  const caps = gate && gate.client === activeClient && gate.epoch === epoch ? gate.caps : null
  const servers = useRelayHosts(caps ? activeClient : null, caps ?? [])
  const available = servers?.filter((s) => !s.wsl && s.relay === 'ready') ?? []
  const server = available.find((s) => s.hostId === remote?.server)
  const scoped =
    server && activeClient && caps
      ? rpcClientForExecutionHost(activeClient, caps, server.hostId)
      : null
  const [revision, reload] = useState(0)
  const request = useMemo(
    () => (scoped ? { scoped, revision, epoch, runtime: server?.runtimeId } : null),
    [scoped, revision, epoch, server?.runtimeId]
  )
  const [result, setResult] = useState<{
    request: typeof request
    data: AccountsSnapshot | null
  } | null>(null)
  useEffect(() => {
    if (!request) {
      setResult(null)
      return
    }
    let current = true
    const controller = new AbortController()
    async function load() {
      if (!request) return
      try {
        const reply = await request.scoped.sendRequest(
          'accounts.list',
          { refreshStaleUsage: true },
          { signal: controller.signal, failWhenDisconnected: true }
        )
        if (current)
          setResult({ request, data: reply.ok ? decodeAccountsSnapshot(reply.result) : null })
      } catch {
        if (current) setResult({ request, data: null })
      }
    }
    void load()
    return () => {
      current = false
      controller.abort()
    }
  }, [request])
  const [refreshingHostId, setRefreshingHostId] = useState<string | null>(null)
  const refreshing = remote
    ? !!request && result?.request !== request
    : host != null && refreshingHostId === host.id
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
  const computerOptions = useMemo(() => hostPickerOptions(t, [...props.hosts]), [props.hosts, t])
  const via = (label: string) =>
    t('home.usage.serverVia', '{{server}} via {{desktop}}', { server: label, desktop: hostTitle })
  const shownTitle = remote ? via(server?.label ?? remote.label) : hostTitle
  const { computer, picker } = useHomeTabComputer({
    label: shownTitle,
    state:
      remote && !scoped
        ? 'disconnected'
        : host
          ? (props.hostStates[host.id] ?? 'disconnected')
          : null,
    pickerTitle: t('home.usage.showUsageFor', 'Show usage for'),
    options: [
      ...computerOptions,
      ...available.map((s) => ({ value: s.hostId, label: via(s.label) })),
      ...(remote && !server ? [{ value: remote.server, label: shownTitle, disabled: true }] : [])
    ],
    selected: remote?.server ?? host?.id ?? '',
    onPick: (value) => {
      const target = available.find((s) => s.hostId === value)
      if (target && host) select({ desktop: host.id, server: target.hostId, label: target.label })
      else if (computerOptions.some((o) => o.value === value)) {
        select(null)
        pick(value)
      }
    },
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: shownTitle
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
              disabled={!connected || !client || (!!remote && !scoped)}
              accessibilityLabel={t('home.usage.refresh', 'Refresh usage')}
              onPress={() => (remote ? reload((n) => n + 1) : void refresh())}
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
        <View style={styles.content}>
          {props.stats ? <MobileHomeStats stats={props.stats} first /> : null}
          {loading ? (
            <MobileStateView
              loading
              title={t('accounts.screen.loadingAccounts', 'Loading accounts…')}
            />
          ) : remote && host ? (
            !request || (result?.request === request && !result.data) ? (
              <UsageEmpty
                message={t(
                  'home.usage.remoteUnavailable',
                  'Server usage unavailable. Check the connection and refresh.'
                )}
              />
            ) : (
              <HostUsage
                active={props.active !== false}
                host={host}
                connected
                snapshot={result?.request === request ? result.data : null}
                first={!props.stats}
              />
            )
          ) : host ? (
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
  onOpenAccounts?: (hostId: string) => void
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
                onPress={
                  props.onOpenAccounts ? () => props.onOpenAccounts?.(props.host.id) : undefined
                }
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
  onPress?: () => void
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
      disabled={!props.onPress}
      accessibilityRole={props.onPress ? 'button' : undefined}
      accessibilityLabel={[title, subtitle, card.active ? t('home.usage.active', 'Active') : null]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint={
        props.onPress
          ? t('home.usage.openComputerAccountsHint', 'Opens this computer’s accounts')
          : undefined
      }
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
