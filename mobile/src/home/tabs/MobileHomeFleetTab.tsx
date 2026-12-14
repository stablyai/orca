import { ChevronLeft, CircleAlert, Network, RefreshCw } from 'lucide-react-native'
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, RefreshControl, ScrollView, View } from 'react-native'
import { HostProtocolGate } from '../../components/host-connection/HostProtocolGate'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NativeScreenErrorBoundary } from '../../components/feedback/NativeScreenRecovery'
import { nativeRenderErrorFrames } from '../../diagnostics/native-render-log'
import { captureBridgeError } from '../../mobile-web-shell/bridge/protocol/bridge-error-capture'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeFleetView } from '../../storage/preferences'
import {
  MobileFleetView,
  type FleetPageFrameProps,
  type MobileFleetPlacement
} from '../../fleet/MobileFleetView'
import { FleetCapabilityProbe } from '../../fleet/use-fleet-coordinator-choices'
import { MobileWorkspaceUsage } from '../../fleet/MobileWorkspaceUsage'
import { MobileFleetHostResources } from '../../fleet/MobileFleetHostResources'
import { useWorkspaceUsage, type WorkspaceUsageRow } from '../../fleet/use-workspace-usage'
import { useHomeTabComputer, type HomeTabComputer } from './MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle,
  type MobileHomeTabTitleState
} from './MobileHomeTabHeader'
import { useHomeFleetChoice } from './use-home-fleet-choice'

const ALL_HOSTS = { kind: 'all' } as const

/** What the tab draws around a Fleet page: its title, the Hosts | Resources switch, the coordinator. */
type FleetTabChrome = {
  title: string
  tabTitle: MobileHomeTabTitleState
  computer: HomeTabComputer | null
  top: ReactNode
  bottomInset: number
}

const FleetTabChromeContext = createContext<FleetTabChrome | null>(null)

/** Fleet: each paired coordinator's hosts, VMs and pools, or CPU, memory, disk and worker slots on
 *  every host the phone reaches. */
export function MobileHomeFleetTab(props: {
  active?: boolean
  hosts: readonly HostProfile[]
  hostStates: Record<string, ConnectionState>
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const active = props.active !== false
  const { view, pickView, coordinator: pickedId, pickCoordinator } = useHomeFleetChoice()
  const [fleetOn, setFleetOn] = useState<ReadonlySet<string>>(() => new Set())
  const report = useCallback((hostId: string, on: boolean) => {
    setFleetOn((prev) => {
      if (prev.has(hostId) === on) {
        return prev
      }
      const next = new Set(prev)
      if (on) {
        next.add(hostId)
      } else {
        next.delete(hostId)
      }
      return next
    })
  }, [])
  const coordinators = useMemo(
    () => props.hosts.filter((host) => fleetOn.has(host.id)),
    [fleetOn, props.hosts]
  )
  const coordinator = coordinators.find((host) => host.id === pickedId) ?? coordinators[0] ?? null
  const coordinatorTitle = useHostDisplay(coordinator).title
  const options = useMemo(() => hostPickerOptions([...coordinators]), [coordinators])
  const { computer, picker } = useHomeTabComputer({
    label: coordinatorTitle,
    state: coordinator ? (props.hostStates[coordinator.id] ?? 'disconnected') : null,
    pickerTitle: t('home.fleetTab.showFleetOf', 'Show the Fleet of'),
    options,
    selected: coordinator?.id ?? '',
    onPick: pickCoordinator,
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: coordinatorTitle
    })
  })
  const tabTitle = useMobileHomeTabTitle({ refreshable: true })
  const title = t('home.tabs.fleet', 'Fleet')
  const top = useMemo(() => <FleetViewSwitch view={view} onPick={pickView} />, [pickView, view])
  const hostsShown = view === 'hosts'
  const shownComputer = hostsShown && coordinator ? computer : null
  const chrome = useMemo(
    (): FleetTabChrome => ({
      title,
      tabTitle,
      computer: shownComputer,
      top,
      bottomInset: props.bottomInset
    }),
    [props.bottomInset, shownComputer, tabTitle, title, top]
  )
  return (
    <FleetTabChromeContext.Provider value={chrome}>
      {/* A crash stays in the tab with its own Retry; another view or coordinator starts clean. */}
      <NativeScreenErrorBoundary
        key={`${view}:${coordinator?.id ?? ''}`}
        logRoute="index/fleet"
        fallback={({ error, retry }) => <FleetTabCrash error={error} onRetry={retry} />}
      >
        {hostsShown ? (
          coordinator ? (
            <HostProtocolGate
              key={coordinator.id}
              hostId={coordinator.id}
              transparentWhilePending
              blocked={
                <FleetTabEmpty
                  title={t(
                    'fleet.page.unreadable',
                    'The coordinator answered in a form this Orca cannot read. Update Orca on both sides.'
                  )}
                />
              }
            >
              <TabFleet
                hostId={coordinator.id}
                active={active}
                onPickCoordinator={pickCoordinator}
              />
            </HostProtocolGate>
          ) : (
            <FleetTabEmpty
              title={t('home.fleetTab.offTitle', 'No computer has Fleet on')}
              message={t(
                'home.fleetTab.offMessage',
                'Turn on Fleet in Settings → Experimental on the computer that coordinates your hosts. Its hosts, VMs and pools show here.'
              )}
            />
          )
        ) : (
          <FleetResources active={active} hosts={props.hosts} />
        )}
      </NativeScreenErrorBoundary>
      {/* Every paired computer is asked once it connects whether its Fleet is on. */}
      {props.hosts.map((host) => (
        <FleetCapabilityProbe key={host.id} hostId={host.id} report={report} />
      ))}
      {picker}
    </FleetTabChromeContext.Provider>
  )
}

function useChrome(): FleetTabChrome {
  const chrome = useContext(FleetTabChromeContext)
  if (!chrome) {
    throw new Error('Fleet tab frames render inside MobileHomeFleetTab')
  }
  return chrome
}

function FleetViewSwitch(props: { view: HomeFleetView; onPick: (view: HomeFleetView) => void }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <MobileSegmentedControl<HomeFleetView>
      fill
      tabs
      selected={props.view}
      onSelect={props.onPick}
      testIDPrefix="home-fleet-view-"
      style={styles.viewSwitch}
      segments={[
        { value: 'hosts', label: t('home.fleetTab.view.hosts', 'Hosts') },
        { value: 'resources', label: t('home.fleetTab.view.resources', 'Resources') }
      ]}
    />
  )
}

function TabFleet(props: {
  hostId: string
  active: boolean
  onPickCoordinator: (hostId: string) => void
}) {
  const { bottomInset } = useChrome()
  const { onPickCoordinator, active } = props
  const placement = useMemo(
    (): MobileFleetPlacement => ({
      Frame: FleetTabFrame,
      onOpenCoordinator: (choice) => onPickCoordinator(choice.hostId),
      toastInset: bottomInset,
      active
    }),
    [active, bottomInset, onPickCoordinator]
  )
  return <MobileFleetView key={props.hostId} hostId={props.hostId} placement={placement} />
}

/** The Fleet page's frame in the tab: the tab's own bar and title, or a back bar for a host's page. */
function FleetTabFrame(props: FleetPageFrameProps) {
  const chrome = useChrome()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const refreshControl = props.onRefresh ? (
    <RefreshControl
      refreshing={props.refreshing ?? false}
      onRefresh={props.onRefresh}
      tintColor={colors.textSecondary}
      colors={[colors.textSecondary]}
    />
  ) : undefined
  if (props.onBack) {
    return (
      <FleetSubPage
        title={props.title}
        subtitle={props.subtitle}
        onBack={props.onBack}
        trailing={props.trailing}
        refreshControl={refreshControl}
        fill={props.fill}
      >
        {props.children}
      </FleetSubPage>
    )
  }
  return (
    <>
      <MobileHomeTabHeader
        title={chrome.title}
        tabTitle={chrome.tabTitle}
        computer={chrome.computer}
        trailing={props.trailing}
      />
      <ScrollAnimated.ScrollView
        {...chrome.tabTitle.scrollProps}
        refreshControl={refreshControl}
        contentContainerStyle={[
          { paddingBottom: chrome.bottomInset + spacing.xl },
          props.fill && styles.fill
        ]}
        showsVerticalScrollIndicator={false}
      >
        <MobileHomeTabTitle
          title={chrome.title}
          tabTitle={chrome.tabTitle}
          computer={chrome.computer}
        />
        <View style={[styles.content, props.fill && styles.fill]}>
          {chrome.top}
          {props.children}
        </View>
      </ScrollAnimated.ScrollView>
    </>
  )
}

/** A host's own page inside the tab: Back to the list it came from; the tab bar stays below. */
function FleetSubPage(props: {
  title: string
  subtitle?: string
  onBack: () => void
  trailing?: ReactNode
  refreshControl?: React.ReactElement<React.ComponentProps<typeof RefreshControl>>
  fill?: boolean
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const chrome = useChrome()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <NavBar
        grouped
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={props.onBack}
          />
        }
        title={props.title}
        subtitle={props.subtitle || undefined}
        trailing={props.trailing}
      />
      <ScrollView
        refreshControl={props.refreshControl}
        contentContainerStyle={[
          styles.content,
          { paddingTop: spacing.sm, paddingBottom: chrome.bottomInset + spacing.xl },
          props.fill && styles.fill
        ]}
        showsVerticalScrollIndicator={false}
      >
        {props.children}
      </ScrollView>
    </>
  )
}

/** The tab's own crash screen: what threw and where, and Retry that redraws only the tab. */
function FleetTabCrash(props: { error: Error; onRetry: () => Promise<void> }) {
  const t = useMobileTranslation()
  const frames = nativeRenderErrorFrames(props.error)
  const what = `${captureBridgeError(props.error).category}: ${props.error.message.split('\n')[0]?.slice(0, 160) ?? ''}`
  return (
    <FleetTabFrame title="" fill>
      <MobileStateView
        icon={CircleAlert}
        title={t('home.fleetTab.crashTitle', 'Fleet could not be shown')}
        message={[what, frames[0]?.trim()].filter(Boolean).join('\n')}
        details={frames.join('\n') || null}
        action={{ label: t('common.retry', 'Retry'), onPress: () => void props.onRetry() }}
      />
    </FleetTabFrame>
  )
}

function FleetTabEmpty(props: { title: string; message?: string }) {
  return (
    <FleetTabFrame title="" fill>
      <MobileStateView icon={Network} title={props.title} message={props.message} />
    </FleetTabFrame>
  )
}

/** Resources: every host's bars, then a host's own page with its last hour. */
function FleetResources(props: { active: boolean; hosts: readonly HostProfile[] }) {
  const t = useMobileTranslation()
  const computers = useMemo(
    () =>
      props.hosts.map((profile) => ({
        id: profile.id,
        name: profile.personalName ?? profile.name
      })),
    [props.hosts]
  )
  const usage = useWorkspaceUsage(ALL_HOSTS, computers, props.active)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const open: WorkspaceUsageRow | null = usage.rows.find((row) => row.key === openKey) ?? null
  const refresh = (
    <NavBarButton
      icon={RefreshCw}
      busy={usage.refreshing}
      accessibilityLabel={t('home.usage.refresh', 'Refresh usage')}
      onPress={() => void usage.refresh()}
    />
  )
  return (
    <>
      {open ? (
        <FleetTabFrame
          title={open.name}
          subtitle={open.via ?? undefined}
          onBack={() => setOpenKey(null)}
          refreshing={usage.refreshing}
          onRefresh={() => void usage.refresh()}
        >
          <MobileFleetHostResources
            active={props.active}
            host={{
              name: open.name,
              sample: open.sample,
              history: open.history,
              usage: open.state
            }}
          />
        </FleetTabFrame>
      ) : (
        <FleetTabFrame
          title=""
          trailing={refresh}
          refreshing={usage.refreshing}
          onRefresh={() => void usage.refresh()}
        >
          <MobileWorkspaceUsage
            scope={ALL_HOSTS}
            rows={usage.rows}
            onOpenHost={(row) => setOpenKey(row.key)}
          />
        </FleetTabFrame>
      )}
      {usage.readers}
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg },
  fill: { flexGrow: 1 },
  viewSwitch: { marginTop: spacing.sm, marginBottom: spacing.xs }
}))
