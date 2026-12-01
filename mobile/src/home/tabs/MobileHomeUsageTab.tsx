import { Gauge, RefreshCw } from 'lucide-react-native'
import { useCallback, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { UsageStatusNote } from '../../accounts/usage/UsageStatusNote'
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { ClaudeIcon, OpenAIIcon } from '../../components/icons/AgentIcons'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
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
import {
  selectHomeUsageSections,
  type HomeUsageCard,
  type HomeUsageProviderKey
} from './home-usage-cards'
import { MobileHomeHostPill, useHomeTabHost } from './MobileHomeHostPill'
import { MobileHomeTabHeader, MobileHomeTabHeaderButton } from './MobileHomeTabHeader'
import { MobileHomeUsageMeter } from './MobileHomeUsageMeter'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import { formatWindowLabel } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-window-label'

const PROVIDER_TITLES: Record<HomeUsageProviderKey, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  grok: 'Grok'
}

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
  provider: HomeUsageProviderKey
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
  const grok = props.provider === 'grok'
  const monthly = card.limits?.monthly
  const weekly = { key: 'weekly', label: t('accounts.screen.weeklyWindow', '7d') } as const
  const windows = grok
    ? [
        monthly && !card.limits?.weekly
          ? ({ key: 'monthly', label: formatWindowLabel(monthly.windowMinutes) } as const)
          : weekly
      ]
    : [{ key: 'session', label: t('accounts.screen.sessionWindow', '5h') } as const, weekly]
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
            ) : grok ? (
              <MobileAgentIcon agentId="grok" size={16} />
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
              <MobileHomeUsageMeter
                key={window.key}
                label={window.label}
                card={card}
                windowKey={window.key}
                now={props.now}
                reducedMotion={props.reducedMotion}
              />
            ))
          : null}
        {grok && card.limits?.error ? <UsageStatusNote limits={card.limits} /> : null}
      </Animated.View>
    </Pressable>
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
