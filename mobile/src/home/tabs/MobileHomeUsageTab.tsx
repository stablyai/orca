import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import type { ProviderKey } from '../../accounts/usage/usage-selectors'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { selectProviderUsage } from '../../composer-usage/agent-usage-provider'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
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
import { selectHomeUsageSections } from './home-usage-cards'
import { MobileHomeUsageCard } from './MobileHomeUsageCard'
import { MobileHomeHostPill, useHomeTabHost } from './MobileHomeHostPill'
import { MobileHomeTabHeader, MobileHomeTabHeaderButton } from './MobileHomeTabHeader'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'

const PROVIDER_TITLES: Record<ProviderKey, string> = { claude: 'Claude Code', codex: 'Codex' }

/** Usage: agent account quota on one desktop, after the totals across all of them. */
export function MobileHomeUsageTab(props: {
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

  // Why: the host pushes the refreshed usage over accounts.subscribe too, so the reply goes unread.
  const refresh = useCallback(async () => {
    if (!client || !host || refreshing) {
      return
    }
    setRefreshingHostId(host.id)
    try {
      await client.sendRequest('accounts.list', { refreshUsage: true })
    } catch {
      // A failed refresh leaves the streamed usage on screen.
    } finally {
      setRefreshingHostId((current) => (current === host.id ? null : current))
    }
  }, [client, host, refreshing])

  return (
    <View style={styles.screen}>
      <MobileHomeTabHeader
        title={t('home.tabs.usage', 'Usage')}
        trailing={
          host ? (
            <MobileHomeTabHeaderButton
              icon={RefreshCw}
              spinning={refreshing}
              disabled={!connected || !client}
              accessibilityLabel={t('home.usage.refresh', 'Refresh usage')}
              onPress={() => void refresh()}
            />
          ) : undefined
        }
      />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: spacing.xl + props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
      >
        {host ? (
          <MobileHomeHostPill
            hosts={props.hosts}
            host={host}
            state={props.hostStates[host.id]}
            pickerTitle={t('home.usage.showUsageFor', 'Show usage for')}
            onPick={pick}
          />
        ) : null}
        {props.stats ? <MobileHomeStats stats={props.stats} first /> : null}
        {host ? (
          <HostUsage
            host={host}
            connected={connected}
            snapshot={props.accountsByHost[host.id] ?? null}
            first={!props.stats}
            onOpenAccounts={props.onOpenAccounts}
          />
        ) : (
          <UsageEmpty
            message={t('home.usage.pairComputer', 'Pair a computer to see agent account usage.')}
          />
        )}
      </ScrollView>
    </View>
  )
}

function HostUsage(props: {
  host: HostProfile
  connected: boolean
  snapshot: AccountsSnapshot | null
  first: boolean
  onOpenAccounts: (hostId: string) => void
}) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const reducedMotion = useReducedMotionEnabled() === true
  const desktop = useHostDisplay(props.host).title
  // Why: the reset countdowns and "Updated" note only flip on minute boundaries.
  const now = useNow(60_000, props.connected)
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
      <View style={styles.loading}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    )
  }
  const snapshot = props.snapshot
  const sections = selectHomeUsageSections(snapshot)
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
      {sections.map((section, index) => {
        const usage = selectProviderUsage(snapshot, section.provider)
        return (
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
                <MobileHomeUsageCard
                  key={card.accountId ?? 'default'}
                  provider={section.provider}
                  card={card}
                  separated={cardIndex > 0}
                  now={now}
                  reducedMotion={reducedMotion}
                  snapshot={snapshot}
                  usage={card.active ? usage : null}
                  onOpenAccounts={() => props.onOpenAccounts(props.host.id)}
                />
              ))}
            </View>
          </View>
        )
      })}
    </Animated.View>
  )
}

function UsageEmpty(props: { message: string }) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <View style={styles.empty}>
      <Gauge size={28} color={colors.textMuted} />
      <Text style={styles.emptyTitle} accessibilityRole="header">
        {t('home.usage.emptyTitle', 'No usage yet')}
      </Text>
      <Text style={styles.emptyBody}>{props.message}</Text>
    </View>
  )
}
