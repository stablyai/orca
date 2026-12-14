// One coordinator's Fleet, drawn in whatever frame its place gives it (its route or Home's tab).
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType
} from 'react'
import { Network, RefreshCw } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { McpPageFrame } from '../mcp-servers/McpPageFrame'
import {
  FLEET_DASHBOARD_RUNTIME_CAPABILITY,
  FLEET_HOST_MEMORY_RUNTIME_CAPABILITY
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FLEET_HISTORY_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-contract'
import { fleetCoordinatorLabel } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { queuedMoveFailureToasts } from '../../../src/shared/orchestration/fleet-dashboard/fleet-queued-move'
import { FLEET_FEATURE_OFF, useMobileFleet } from './use-mobile-fleet'
import { useMobileFleetActions } from './use-mobile-fleet-actions'
import { MobileFleetEvents, MobileFleetPools } from './MobileFleetLists'
import { MobileFleetSheets } from './MobileFleetSheets'
import { MobileFleetRoleSheets } from './MobileFleetRoleSheets'
import { MobileRemoveHostSheet } from './MobileRemoveHostSheet'
import { MobileFleetTrustSheets } from './MobileFleetTrustSheets'
import { useMobileFleetWorkerOpen } from './use-mobile-fleet-worker-open'
import { WORKER_JOIN_CAPABILITY } from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import { useMobileWorkerJoin } from './use-mobile-worker-join'
import { fleetPoolCount } from '../../../src/shared/orchestration/fleet-dashboard/worker-join-display'
import { useJoinLinkIntent, useWorkerJoinSheets } from './worker-join-sheet-state'
import { MobileWorkerJoinSheets } from './MobileWorkerJoinSheets'
import { MobileJoinablePools } from './MobileWorkerJoinLists'
import { MobileFleetWorkerTree } from './MobileFleetWorkerTree'
import { MobileFleetPoolsHeader } from './MobileFleetPoolsHeader'
import { MobileFleetWorkerDetails } from './MobileFleetWorkerDetails'
import {
  FleetCapabilityProbe,
  useFleetCoordinatorChoices,
  type FleetCoordinatorChoice
} from './use-fleet-coordinator-choices'
import { useMobileHostAgents } from './use-mobile-host-agents'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useNow } from '../hooks/use-now'
import { MobileFleetHostResourcesPage } from './MobileFleetHostResourcesPage'
import type { FleetUsageHost } from './use-mobile-fleet-host-memory'
import { FLEET_HOST_RECLAIM_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-reclaim-contract'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { SpaceReclaimCandidate } from '../../../src/shared/workspace-disk-space/space-reclaim-types'
import { useMobileFleetReclaim, type FleetReclaimHost } from './use-mobile-fleet-reclaim'
import { MobileFleetReclaim } from './MobileFleetReclaim'
import { MobileFleetHistory } from './MobileFleetHistory'
import { useMobileFleetHistory } from './use-mobile-fleet-history'

type FleetTab = 'hosts' | 'pools' | 'history' | 'events'

// The hosts' CPU, RAM and disk: asked again this often while the Hosts tab shows (the coordinator
// asks hosts at most once per 30 s however many phones ask).
const FLEET_FACTS_REFRESH_MS = 30_000

function isFleetTab(value: string): value is FleetTab {
  return value === 'hosts' || value === 'pools' || value === 'history' || value === 'events'
}

export type FleetPageFrameProps = ComponentProps<typeof McpPageFrame>

/** Where Fleet sits: its own route, or a Home tab that draws the frame and picks the coordinator. */
export type MobileFleetPlacement = {
  /** Draws each page; a sub-page passes onBack, the Fleet page only when it can be left. */
  Frame: ComponentType<FleetPageFrameProps>
  /** Leaves Fleet; absent in a tab, which has nowhere to go back to. */
  onLeave?: () => void
  onOpenCoordinator: (choice: FleetCoordinatorChoice, tab: string) => void
  /** Above the bottom chrome, so a toast clears a tab bar. */
  toastInset: number
  /** False while a hidden tab keeps it mounted: nothing is read, the last snapshot stays. */
  active?: boolean
}

/** One coordinator's Fleet: hosts, pools, history and events, with the owner's actions. */
export function MobileFleetView({
  hostId,
  joinIntent,
  initialTab,
  placement
}: {
  hostId: string
  joinIntent?: string
  initialTab?: string
  placement: MobileFleetPlacement
}) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const { Frame, onLeave } = placement
  const shown = placement.active !== false
  const { client, state } = useHostClient(hostId)
  const { statusPending } = useHostProtocolGates()
  const capable = useRouteCapability(FLEET_DASHBOARD_RUNTIME_CAPABILITY)
  const { message, showToast } = useTransientToast()
  const onFleetFrame = useCallback(
    (frame: unknown) => {
      for (const failure of queuedMoveFailureToasts(t, frame)) {
        showToast(failure.text)
      }
    },
    [showToast, t]
  )
  const fleet = useMobileFleet(
    capable && shown ? client : null,
    state === 'connected',
    onFleetFrame
  )
  const actions = useMobileFleetActions(client, fleet.reload, showToast)
  const openWorker = useMobileFleetWorkerOpen(hostId, client, showToast)
  const [tab, setTab] = useState<FleetTab>(
    initialTab && isFleetTab(initialTab) ? initialTab : 'hosts'
  )
  const profile = useHostProfile(hostId)
  const hostName =
    profile?.personalName ?? profile?.name ?? t('fleet.coordinator.selfTitle', 'This coordinator')
  const coordinatorChoices = useFleetCoordinatorChoices(hostId)
  const others = coordinatorChoices.choices
  const openCoordinator = (choice: FleetCoordinatorChoice) =>
    placement.onOpenCoordinator(choice, tab)
  const snapshot = fleet.snapshot
  const agents = useMobileHostAgents(capable ? client : null, snapshot?.at ?? null)
  const joinable = useRouteCapability(WORKER_JOIN_CAPABILITY)
  const join = useMobileWorkerJoin(
    capable && joinable ? client : null,
    snapshot?.at ?? null,
    t,
    showToast
  )
  const sheets = useWorkerJoinSheets()
  const openSheet = sheets.open
  // The host screen's "+" lands here with ?join=link; it asks once.
  useJoinLinkIntent(joinable && joinIntent === 'link', () => {
    setTab('pools')
    openSheet({ kind: 'linkTtl' })
  })
  // Turned off on the coordinator while open: leave, as the menu no longer offers it.
  const off = fleet.error === FLEET_FEATURE_OFF
  useEffect(() => {
    if (off) {
      onLeave?.()
    }
  }, [off, onLeave])
  const usageCapable = useRouteCapability(FLEET_HOST_MEMORY_RUNTIME_CAPABILITY)
  const [usageHost, setUsageHost] = useState<FleetUsageHost | null>(null)
  const openUsage = capable && usageCapable ? setUsageHost : null
  const historyCapable = useRouteCapability(FLEET_HISTORY_RUNTIME_CAPABILITY)
  const history = useMobileFleetHistory(
    shown && capable && historyCapable && (tab === 'history' || tab === 'hosts') ? client : null,
    snapshot?.at ?? null
  )
  const reclaimCapable = useRouteCapability(FLEET_HOST_RECLAIM_RUNTIME_CAPABILITY)
  const [reclaimHost, setReclaimHost] = useState<FleetReclaimHost | null>(null)
  const reclaim = useMobileFleetReclaim(reclaimHost ? client : null, reclaimHost?.id ?? null)
  const openReclaim = capable && reclaimCapable ? setReclaimHost : null
  const factsTick = useNow(
    FLEET_FACTS_REFRESH_MS,
    shown &&
      capable &&
      snapshot !== null &&
      tab === 'hosts' &&
      usageHost === null &&
      reclaimHost === null
  )
  const refreshFacts = fleet.refresh
  const firstTick = useRef(factsTick)
  useEffect(() => {
    // Not on mount, while the first snapshot is read; then on each tick and on coming back.
    if (factsTick !== firstTick.current) {
      void refreshFacts()
    }
  }, [factsTick, refreshFacts])
  const nowMs = snapshot ? Date.parse(snapshot.at) : 0
  if (reclaimHost !== null) {
    const applyReclaim = async (candidate: SpaceReclaimCandidate) => {
      const result = await reclaim.apply(candidate)
      showToast(
        result.ok
          ? result.freedBytes === null
            ? t('workspaceSpace.reclaim.removed', 'Removed on {{host}}', { host: reclaimHost.name })
            : t('workspaceSpace.reclaim.freed', 'Freed {{size}} on {{host}}', {
                size: formatBytes(result.freedBytes),
                host: reclaimHost.name
              })
          : `${t('workspaceSpace.reclaim.notRemoved', 'Not removed')}: ${result.message}`
      )
      void fleet.refresh()
    }
    return (
      <>
        <Frame
          title={t('workspaceSpace.reclaim.title', 'Free up space on {{host}}', {
            host: reclaimHost.name
          })}
          onBack={() => setReclaimHost(null)}
          fill={reclaim.state.kind !== 'scanned'}
          refreshing={reclaim.refreshing}
          onRefresh={() => void reclaim.refresh()}
        >
          <MobileFleetReclaim
            state={reclaim.state}
            hostName={reclaimHost.name}
            busyIds={reclaim.busyIds}
            onApply={(candidate) => void applyReclaim(candidate)}
          />
        </Frame>
        <TransientToast message={message} bottomInset={placement.toastInset} />
      </>
    )
  }
  if (usageHost !== null) {
    return (
      <>
        <MobileFleetHostResourcesPage
          Frame={Frame}
          coordinatorId={hostId}
          client={client}
          host={usageHost}
          hosts={snapshot?.hosts.items ?? []}
          onBack={() => setUsageHost(null)}
        />
        <TransientToast message={message} bottomInset={placement.toastInset} />
      </>
    )
  }
  return (
    <>
      <Frame
        title={t('fleet.page.title', 'Fleet')}
        subtitle={snapshot ? fleetCoordinatorLabel(t, snapshot.coordinator, nowMs) : undefined}
        onBack={onLeave}
        fill={!capable || snapshot === null}
        refreshing={capable && snapshot !== null ? fleet.refreshing : undefined}
        onRefresh={capable && snapshot !== null ? () => void fleet.refresh() : undefined}
        trailing={
          capable ? (
            <NavBarButton
              icon={RefreshCw}
              accessibilityLabel={t('fleet.page.refresh', 'Ask hosts now')}
              disabled={fleet.refreshing}
              onPress={() => void fleet.refresh()}
            />
          ) : undefined
        }
      >
        {!capable ? (
          <MobileStateView
            icon={Network}
            loading={statusPending}
            title={
              statusPending
                ? t('fleet.page.loading', 'Reading the fleet…')
                : t(
                    'fleet.mobile.off',
                    'The Fleet page is off on this computer. Turn it on in Settings → Experimental there.'
                  )
            }
          />
        ) : snapshot === null ? (
          <MobileStateView
            icon={Network}
            loading={fleet.error === null}
            title={
              fleet.error === null
                ? t('fleet.page.loading', 'Reading the fleet…')
                : fleet.error === 'unreadable'
                  ? t(
                      'fleet.page.unreadable',
                      'The coordinator answered in a form this Orca cannot read. Update Orca on both sides.'
                    )
                  : t('fleet.page.error', 'The coordinator did not answer: {{reason}}', {
                      reason: fleet.error
                    })
            }
          />
        ) : (
          <>
            <MobileSegmentedControl
              fill
              tabs
              segments={[
                {
                  value: 'hosts',
                  label: t('fleet.tab.hosts', 'Hosts ({{n}})', { n: snapshot.hosts.items.length })
                },
                {
                  value: 'pools',
                  label: t('fleet.tab.pools', 'Pools ({{n}})', {
                    n: fleetPoolCount(snapshot.pools.items, joinable ? join.pools : null)
                  })
                },
                ...(historyCapable
                  ? [{ value: 'history', label: t('fleet.tab.history', 'History') }]
                  : []),
                { value: 'events', label: t('fleet.tab.events', 'Events') }
              ]}
              selected={tab}
              onSelect={(value) => setTab(isFleetTab(value) ? value : 'hosts')}
            />
            {tab === 'hosts' ? (
              <MobileFleetWorkerTree
                snapshot={snapshot}
                selfKey={hostId}
                hostName={hostName}
                joined={joinable ? join.workers : null}
                actions={actions}
                sheets={joinable ? sheets : null}
                others={others}
                onOpenCoordinator={openCoordinator}
                agents={agents}
                history={historyCapable ? history.history : null}
                onOpenUsage={openUsage}
                onOpenReclaim={openReclaim}
              />
            ) : tab === 'pools' ? (
              <>
                <MobileFleetPoolsHeader
                  hostName={hostName}
                  others={others}
                  onOpenCoordinator={openCoordinator}
                  join={joinable ? join : null}
                  sheets={joinable ? sheets : null}
                  nowMs={nowMs}
                />
                {joinable ? <MobileJoinablePools join={join} sheets={sheets} /> : null}
                <MobileFleetPools
                  pools={snapshot.pools.items}
                  projects={snapshot.projects.items}
                  nowMs={nowMs}
                  actions={actions}
                  first={false}
                />
                <MobileFleetWorkerDetails
                  snapshot={snapshot}
                  hostName={hostName}
                  joined={joinable ? join.workers : null}
                  actions={actions}
                />
              </>
            ) : tab === 'history' ? (
              <MobileFleetHistory
                history={history.history}
                hours={history.hours}
                selfName={hostName}
                pools={[
                  ...snapshot.pools.items.map((pool) => pool.pool.name),
                  ...(joinable ? (join.pools ?? []).map((pool) => pool.pool.name) : [])
                ]}
                locale={locale}
                onOpen={(work) =>
                  openWorker(
                    { environmentId: work.place.environmentId },
                    {
                      dispatchId: work.dispatchId,
                      taskId: work.taskId,
                      title: work.title,
                      agent: work.agent,
                      status: work.outcome,
                      startedAt: work.startedAt
                    }
                  )
                }
                onShowWeek={history.showWeek}
              />
            ) : (
              <MobileFleetEvents events={snapshot.events.items} locale={locale} />
            )}
          </>
        )}
      </Frame>
      <MobileFleetSheets
        actions={actions}
        hosts={snapshot?.hosts.items ?? []}
        onOpenWorker={openWorker}
        onOpenUsage={openUsage}
        onOpenReclaim={openReclaim}
      />
      <MobileFleetRoleSheets actions={actions} />
      <MobileRemoveHostSheet
        host={actions.sheet?.kind === 'removeHost' ? actions.sheet.host : null}
        client={client}
        onClose={actions.close}
        onRemoved={fleet.reload}
      />
      <MobileFleetTrustSheets actions={actions} />
      {joinable ? (
        <MobileWorkerJoinSheets
          join={join}
          sheets={sheets}
          hosts={snapshot?.hosts.items ?? []}
          fleetActions={actions}
          nowMs={nowMs}
          showToast={showToast}
        />
      ) : null}
      {coordinatorChoices.all.map((choice) => (
        <FleetCapabilityProbe
          key={choice.hostId}
          hostId={choice.hostId}
          report={coordinatorChoices.report}
        />
      ))}
      <TransientToast message={message} bottomInset={placement.toastInset} />
    </>
  )
}
