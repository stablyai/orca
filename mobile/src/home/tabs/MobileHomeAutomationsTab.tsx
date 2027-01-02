import { CalendarClock } from 'lucide-react-native'
import { Fragment, useCallback, useLayoutEffect, useState } from 'react'
import { Alert, Animated as ScrollAnimated, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { useAutomationServer } from '../../automations/use-automation-server'
import type { AutomationsPageOptions } from '../../automations/use-open-mobile-automations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { useAutomationCatalog } from '../../automations/use-automation-catalog'
import { useAutomationRuns } from '../../automations/use-automation-runs'
import { useAutomationSwitches } from '../../automations/use-automation-switches'
import { useAutomationProjectNames } from '../../automations/use-automation-project-names'
import { automationsEmptyMessage, automationsEmptyTitle } from '../../automations/AutomationList'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeAutomationRow, MobileHomeAutomationRunRow } from './MobileHomeAutomationRows'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import { useHomeTabHost } from './home-tab-host'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileAgentHostContext, mobileAgentHostKey } from '../../agents/mobile-agent-host-context'

const RECENT_RUN_LIMIT = 5

export type HomeAutomationTarget = { hostId: string; server?: string }

export function MobileHomeAutomationsTab(props: {
  active?: boolean
  screenFocused?: boolean
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostCatalog: readonly HostCatalogEntry[]
  hostCatalogLoaded: boolean
  hostCatalogAuthoritative: boolean
  hostStates: Record<string, ConnectionState>
  bottomInset: number
  onOpenAutomation: (hostId: string, options: AutomationsPageOptions) => void
  onHostChange: (target: HomeAutomationTarget | null) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { host, loading, pick } = useHomeTabHost('automations', {
    hosts: props.hosts,
    preferred: props.connectedHosts,
    catalog: props.hostCatalog,
    catalogLoaded: props.hostCatalogLoaded,
    catalogAuthoritative: props.hostCatalogAuthoritative
  })
  const hostId = host?.id
  const { client, state } = useHostClient(hostId, { passive: true })
  const { hostCapabilities } = useHostStatusGates({ hostId, client, connState: state })
  const [selection, setSelection] = useState<HomeAutomationTarget | null>(null)
  const server = selection?.hostId === hostId ? selection?.server : undefined
  const relay = useAutomationServer({
    client,
    hostCapabilities,
    authority: server ?? 'paired',
    active: props.active || server !== undefined
  })
  const unavailable = !!server && !relay.client
  const { onHostChange, onOpenAutomation } = props
  useLayoutEffect(() => {
    onHostChange(hostId && !unavailable ? { hostId, server } : null)
  }, [hostId, server, unavailable, onHostChange])
  const openAutomation = useCallback(
    (automation: string, run?: string) =>
      hostId ? onOpenAutomation(hostId, { automation, run, server }) : undefined,
    [hostId, server, onOpenAutomation]
  )
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.automations', 'Automations')
  const desktop = useHostDisplay(host).title
  const hostTitle = relay.options.find((option) => option.value === server)?.label ?? desktop
  const desktopState = hostId ? (props.hostStates[hostId] ?? 'disconnected') : null
  const { computer, picker } = useHomeTabComputer({
    label: hostTitle,
    state: unavailable ? 'disconnected' : desktopState,
    pickerTitle: t('home.automationsTab.showFor', 'Show automations for'),
    options: [
      ...hostPickerOptions(t, [...props.hosts]).map((option) => ({
        ...option,
        value: `desktop:${option.value}`
      })),
      // Two desktops can each have a server of the same name.
      ...relay.options.map((option) => ({
        ...option,
        subtitle: [desktop, option.subtitle].filter(Boolean).join(' · ')
      }))
    ],
    selected: server ?? `desktop:${hostId}`,
    onPick: (value) => {
      if (value.startsWith('desktop:')) {
        setSelection(null)
        pick(value.slice('desktop:'.length))
      } else if (hostId) {
        setSelection({ hostId, server: value })
      }
    },
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: server ? `${hostTitle}, ${desktop}` : hostTitle
    })
  })
  return (
    <>
      <MobileHomeTabHeader title={title} tabTitle={tabTitle} computer={host ? computer : null} />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          {loading ? (
            <MobileStateView
              loading
              title={t('home.automationsTab.loading', 'Loading automations…')}
            />
          ) : host ? (
            <HostAutomations
              key={JSON.stringify([host.id, server])}
              client={server ? relay.client : client}
              // Stays mounted through a dropped connection: mounting again would count as a tap.
              server={server ? { id: server, title: hostTitle, unavailable } : undefined}
              active={props.active !== false}
              screenFocused={props.screenFocused !== false}
              host={host}
              state={props.hostStates[host.id]}
              onOpen={openAutomation}
            />
          ) : (
            <AutomationsEmpty
              title={t('home.automationsTab.emptyTitle', 'Schedule agent work')}
              message={t(
                'home.automationsTab.pairComputer',
                'Pair a computer to view and run automations.'
              )}
            />
          )}
        </View>
      </ScrollAnimated.ScrollView>
      {picker}
    </>
  )
}

function HostAutomations(props: {
  active: boolean
  screenFocused: boolean
  host: HostProfile
  client: RpcClient | null
  server?: { id: string; title: string; unavailable: boolean }
  state: ConnectionState | undefined
  onOpen: (automationId: string, runId?: string) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const desktop = useHostDisplay(props.host).title
  const { client, server } = props
  // Only opening the tab counts as a tap; coming back to Home from a page does not.
  const tap = props.active ? '' : null
  const catalog = useAutomationCatalog(
    props.host.id,
    client,
    normalizeExecutionHostId(server?.id) ?? undefined,
    {
      reading: props.active && props.screenFocused,
      tap
    }
  )
  const history = useAutomationRuns(
    client,
    null,
    catalog.revision,
    catalog.connected && props.active,
    undefined,
    !server || props.screenFocused,
    tap
  )
  const switches = useAutomationSwitches(catalog, { failed: Alert.alert })
  const reducedMotion = useReduceMotion()
  const now = useNow(60_000, props.active)
  const projectName = useAutomationProjectNames(props.host.id, client, !server, props.active)
  const emptyTitle = t('home.automationsTab.emptyTitle', 'Schedule agent work')

  if (!catalog.loaded) {
    if (server?.unavailable) {
      return (
        <AutomationsEmpty
          title={server.title}
          message={t('automations.mobile.unavailable', 'Unavailable')}
        />
      )
    }
    // The catalog reports an old desktop's missing automation methods with this sentence.
    if (catalog.error && catalog.hostOutdated) {
      return (
        <HostUpdateNotice
          hostId={props.host.id}
          hostName={desktop}
          serverName={server?.title}
          variant="screen"
          feature={t('home.automationsTab.needsNewerOrca', 'Automations need a newer version.')}
        />
      )
    }
    if (props.state !== 'connected') {
      return (
        <AutomationsEmpty
          title={emptyTitle}
          message={t(
            'home.automationsTab.connectDesktop',
            'Connect {{desktop}} to view and run automations.',
            { desktop }
          )}
        />
      )
    }
    if (catalog.error) {
      return (
        <AutomationsEmpty
          title={emptyTitle}
          message={describeLoadError(catalog.error, t).message}
          onRetry={catalog.connected ? () => void catalog.refresh(true) : undefined}
        />
      )
    }
    return (
      <MobileStateView loading title={t('home.automationsTab.loading', 'Loading automations…')} />
    )
  }
  if (catalog.rows.length === 0) {
    return (
      <AutomationsEmpty title={automationsEmptyTitle(t)} message={automationsEmptyMessage(t)} />
    )
  }
  const runs = history.runs.slice(0, RECENT_RUN_LIMIT)
  const agentHost = mobileAgentHostKey(
    props.host.id,
    normalizeExecutionHostId(server?.id) ?? undefined
  )
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <Animated.View entering={reducedMotion ? undefined : FadeIn.duration(180)}>
        <MobileHomeSectionHeading
          title={t('home.automationsTab.scheduled', 'Scheduled')}
          count={catalog.rows.length}
          first={false}
        />
        <View style={list.group}>
          {catalog.rows.map((row, index) => (
            <Fragment key={row.automation.id}>
              {index > 0 ? <View style={[list.separator, list.fullSeparator]} /> : null}
              <MobileHomeAutomationRow
                row={row}
                project={projectName(row.automation)}
                enabled={switches.enabledOf(row)}
                disabled={!catalog.connected}
                onToggle={switches.toggle}
                onOpen={props.onOpen}
              />
            </Fragment>
          ))}
        </View>
        {runs.length > 0 ? (
          <>
            <MobileHomeSectionHeading
              title={t('automations.mobile.recentRuns', 'Recent runs')}
              first={false}
            />
            <View style={list.group}>
              {runs.map((run, index) => (
                <Fragment key={run.id}>
                  {index > 0 ? <View style={list.separator} /> : null}
                  <MobileHomeAutomationRunRow run={run} now={now} onOpen={props.onOpen} />
                </Fragment>
              ))}
            </View>
          </>
        ) : null}
      </Animated.View>
    </MobileAgentHostContext.Provider>
  )
}

function AutomationsEmpty(props: { title: string; message: string; onRetry?: () => void }) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={CalendarClock}
      title={props.title}
      message={props.message}
      action={props.onRetry && { label: t('common.retry', 'Retry'), onPress: props.onRetry }}
    />
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
