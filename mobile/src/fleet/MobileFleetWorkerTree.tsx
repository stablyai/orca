import { useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type {
  FleetHost,
  FleetSnapshot
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetCoordinatorLabel,
  fleetHostStateLabel,
  fleetPoolManagerState,
  type FleetTranslate
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetGroupLoad,
  fleetHostName,
  groupFleetWorkers,
  type FleetWorkerEntry,
  type FleetWorkerGroup
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-groups'
import { fleetHostResourceSample } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import {
  fleetAgentsSummary,
  type FleetHostAgents
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-agents'
import type { FleetHistory } from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-contract'
import {
  isFleetHostExpanded,
  setFleetHostExpanded
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-expanded-hosts'
import type { JoinedWorker } from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import type { MobileFleetActions } from './use-mobile-fleet-actions'
import type { WorkerJoinSheets } from './worker-join-sheet-state'
import { fleetStateColor } from './fleet-state-color'

/** Computer use the host offers its coordinator; null when it offers none (or does not say). */
function computerUseText(t: FleetTranslate, host: FleetHost): string | null {
  const offer = host.facts?.computerUse ?? null
  if (offer === null || offer.state === 'off') {
    return null
  }
  return offer.state === 'ready'
    ? t('fleet.computerUse.ready', 'Computer use')
    : t('fleet.computerUse.unavailable', 'Computer use unavailable')
}
import type { FleetCoordinatorChoice } from './use-fleet-coordinator-choices'
import type { FleetUsageHost } from './use-mobile-fleet-host-memory'
import type { FleetReclaimHost } from './use-mobile-fleet-reclaim'
import { fleetHostLowDisk, MobileLowDiskChip } from './MobileFleetLowDisk'
import { MobileFleetSelfHost } from './MobileFleetSelfHost'
import { MobileHostMetricBars } from './MobileHostMetricBars'
import { MobileHostHistoryBars } from './MobileHostHistoryBars'
import { hostResourceMetrics } from './host-resource-metrics'

/** A row's CPU, memory, disk and worker bars, as Resources draws them, then its worker history. */
function FleetHostBars({
  host,
  at,
  history,
  slots = true
}: {
  host: FleetHost
  at: string
  history: FleetHistory | null
  /** false for a host that takes no work (a pool's manager). */
  slots?: boolean
}) {
  const t = useMobileTranslation()
  const metrics = hostResourceMetrics(t, fleetHostResourceSample(host, at))
  return (
    <>
      <MobileHostMetricBars
        compact
        metrics={slots ? metrics : metrics.filter((m) => m.id !== 'slots')}
      />
      {history ? (
        <MobileHostHistoryBars history={history} environmentId={host.environmentId} />
      ) : null}
    </>
  )
}

function noResourcesText(t: FleetTranslate, host: FleetHost): string | null {
  return host.facts?.resources ? null : t('fleet.tree.noResources', 'no resources reported yet')
}

function joinedLine(parts: (string | null)[]): string | undefined {
  return parts.filter((part): part is string => part !== null).join(' · ') || undefined
}

/** The Hosts tab as a tree: this coordinator and its room, its workers by machine and by pool,
 *  then the other coordinators this phone reads, each opening its own Fleet. */
export function MobileFleetWorkerTree({
  snapshot,
  selfKey,
  hostName,
  joined,
  actions,
  sheets,
  others,
  onOpenCoordinator,
  agents,
  history,
  onOpenUsage,
  onOpenReclaim
}: {
  snapshot: FleetSnapshot
  /** Finished work by host; null while unread or when the coordinator cannot report it. */
  history: FleetHistory | null
  /** The paired host this Fleet belongs to, so each coordinator remembers its own open rows. */
  selfKey: string
  /** What this coordinator's own runtime lists running; null until read. */
  agents: FleetHostAgents | null
  hostName: string
  joined: JoinedWorker[] | null
  actions: MobileFleetActions
  sheets: WorkerJoinSheets | null
  others: FleetCoordinatorChoice[]
  onOpenCoordinator: (choice: FleetCoordinatorChoice) => void
  /** Opens a host's usage by workspace; null when the coordinator cannot report it. */
  onOpenUsage: ((host: FleetUsageHost) => void) | null
  /** Opens Free up space on a host; null when the coordinator cannot relay it. */
  onOpenReclaim: ((host: FleetReclaimHost) => void) | null
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const nowMs = Date.parse(snapshot.at)
  const self = snapshot.hosts.items.find((h) => h.environmentId === 'local') ?? null
  const tree = useMemo(
    () => groupFleetWorkers(snapshot.hosts.items, snapshot.pools.items, joined ?? []),
    [joined, snapshot]
  )
  const lowDisk = (host: FleetHost, name = fleetHostName(host)) =>
    onOpenReclaim && fleetHostLowDisk(host) ? (
      <MobileLowDiskChip
        hostName={name}
        onPress={() => onOpenReclaim({ id: host.environmentId, name })}
      />
    ) : undefined
  const open = (entry: FleetWorkerEntry) => {
    const worker = entry.joined
    if (worker && sheets) {
      sheets.open({ kind: 'worker', worker })
    } else {
      actions.setSheet({ kind: 'host', host: entry.host })
    }
  }
  return (
    <View>
      <SectionHeader first title={hostName} />
      <MobileFleetSelfHost
        expansionKey={`${selfKey}:local`}
        title={fleetCoordinatorLabel(t, snapshot.coordinator, nowMs)}
        subtitle={
          self
            ? joinedLine([
                t('fleet.host.version', 'Orca {{version}}', {
                  version: self.facts?.appVersion ?? t('fleet.notAvailable', 'not available')
                }),
                agents ? fleetAgentsSummary(t, agents) : null,
                noResourcesText(t, self)
              ])
            : undefined
        }
        detail={self ? <FleetHostBars host={self} at={snapshot.at} history={history} /> : undefined}
        lowDisk={self ? lowDisk(self, hostName) : undefined}
        agents={agents}
        onOpenUsage={onOpenUsage ? () => onOpenUsage({ id: 'local', name: hostName }) : null}
        onOpenReclaim={onOpenReclaim ? () => onOpenReclaim({ id: 'local', name: hostName }) : null}
      />
      <WorkerPart
        expansionKey={`${selfKey}:machines`}
        title={t('fleet.tree.machines', 'VMs and machines ({{n}})', {
          n: tree.machines.reduce((n, g) => n + g.entries.length, 0)
        })}
        empty={t('fleet.tree.noMachines', 'No machine works for this coordinator yet.')}
        groups={tree.machines}
        at={snapshot.at}
        history={history}
        onOpen={open}
        lowDisk={lowDisk}
      />
      <WorkerPart
        expansionKey={`${selfKey}:pooled`}
        title={t('fleet.tree.kubernetes', 'Kubernetes and pools ({{n}})', {
          n: tree.pooled.reduce((n, g) => n + g.entries.length, 0)
        })}
        empty={t('fleet.tree.noPods', 'No pod or pool member works for this coordinator yet.')}
        groups={tree.pooled}
        at={snapshot.at}
        history={history}
        onOpen={open}
        lowDisk={lowDisk}
      />
      {tree.remote.length > 0 ? (
        <>
          <SectionHeader
            title={t('fleet.tree.remoteHosts', 'Hosts, not workers ({{n}})', {
              n: tree.remote.length
            })}
          />
          <ListGroup>
            {tree.remote.map((entry) => (
              <ListRow
                key={entry.host.environmentId}
                title={fleetHostName(entry.host)}
                subtitle={joinedLine([
                  t('fleet.role.remoteLine', 'Remote host · not a fleet worker'),
                  noResourcesText(t, entry.host),
                  computerUseText(t, entry.host)
                ])}
                fullWidthDetail
                detail={<FleetHostBars host={entry.host} at={snapshot.at} history={history} />}
                value={fleetHostStateLabel(t, entry.host)}
                valueColor={fleetStateColor(colors, entry.host)}
                accessory={lowDisk(entry.host)}
                navigates
                onPress={() => actions.setSheet({ kind: 'host', host: entry.host })}
              />
            ))}
          </ListGroup>
        </>
      ) : null}
      {others.length > 0 ? (
        <>
          <SectionHeader title={t('fleet.tree.otherCoordinators', 'Other coordinators')} />
          <ListGroup>
            {others.map((choice) => (
              <ListRow
                key={choice.hostId}
                title={choice.name}
                navigates
                onPress={() => onOpenCoordinator(choice)}
              />
            ))}
          </ListGroup>
        </>
      ) : null}
    </View>
  )
}

/** Open until the owner first closes it; kept per key while the app runs. */
function useFleetSectionOpen(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => isFleetHostExpanded(key, true))
  return [
    open,
    () => {
      setFleetHostExpanded(key, !open)
      setOpen(!open)
    }
  ]
}

function WorkerPart({
  expansionKey,
  title,
  empty,
  groups,
  at,
  history,
  onOpen,
  lowDisk
}: {
  expansionKey: string
  title: string
  empty: string
  groups: FleetWorkerGroup[]
  at: string
  history: FleetHistory | null
  onOpen: (entry: FleetWorkerEntry) => void
  lowDisk: (host: FleetHost) => ReactNode
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [open, toggle] = useFleetSectionOpen(expansionKey)
  // Pools fold one by one; the group draws its rows flat so ListGroup puts hairlines between them.
  const [, setRevision] = useState(0)
  const groupKey = (group: FleetWorkerGroup) => `${expansionKey}:${group.key}`
  const toggleGroup = (group: FleetWorkerGroup) => {
    setFleetHostExpanded(groupKey(group), !isFleetHostExpanded(groupKey(group), true))
    setRevision((n) => n + 1)
  }
  const entryRow = (entry: FleetWorkerEntry) => (
    <ListRow
      key={entry.host.environmentId}
      title={fleetHostName(entry.host)}
      subtitle={joinedLine([
        noResourcesText(t, entry.host),
        entry.host.fleetRole === 'stopping' ? t('fleet.role.leaving', 'Leaving the fleet') : null,
        computerUseText(t, entry.host),
        entry.joined && !entry.joined.connected
          ? t('fleet.join.workers.offline', 'not connected')
          : null
      ])}
      fullWidthDetail
      detail={<FleetHostBars host={entry.host} at={at} history={history} />}
      value={fleetHostStateLabel(t, entry.host)}
      valueColor={fleetStateColor(colors, entry.host)}
      accessory={lowDisk(entry.host)}
      navigates
      onPress={() => onOpen(entry)}
    />
  )
  const managerRow = (manager: FleetWorkerEntry) => (
    <ListRow
      key={`manager:${manager.host.environmentId}`}
      title={t('fleet.tree.manager', 'Manager {{name}}', { name: fleetHostName(manager.host) })}
      subtitle={noResourcesText(t, manager.host) ?? undefined}
      fullWidthDetail
      detail={<FleetHostBars host={manager.host} at={at} history={null} slots={false} />}
      value={fleetPoolManagerState(t, manager) ?? undefined}
      navigates
      onPress={() => onOpen(manager)}
    />
  )
  const groupRows = (group: FleetWorkerGroup): ReactNode[] => {
    if (group.kind !== 'pooled') {
      const head =
        group.entries.length > 1 ? (
          <ListRow
            key={`${group.key}:head`}
            title={t('fleet.tree.machine', '{{name}} · {{n}} servers on one machine', {
              name: group.label,
              n: group.entries.length
            })}
            wrapTitle
          />
        ) : null
      return [head, ...group.entries.map(entryRow)]
    }
    const groupOpen = isFleetHostExpanded(groupKey(group), true)
    return [
      <ListRow
        key={`${group.key}:head`}
        title={t('fleet.tree.pool', 'Pool {{name}} · {{n}} members · {{load}} running', {
          name: group.label,
          n: group.entries.length,
          load: fleetGroupLoad(group)
        })}
        wrapTitle
        expanded={groupOpen}
        accessory={
          <DisclosureChevron expanded={groupOpen} collapsedDeg={-90} expandedDeg={0}>
            <ChevronDown size={15} color={colors.textMuted} strokeWidth={2.2} />
          </DisclosureChevron>
        }
        onPress={() => toggleGroup(group)}
      />,
      ...(groupOpen
        ? [group.manager ? managerRow(group.manager) : null, ...group.entries.map(entryRow)]
        : [])
    ]
  }
  return (
    <>
      <SectionHeader title={title} expanded={open} onToggle={toggle} />
      {open ? (
        <ListGroup>
          {groups.length === 0 ? <ListRow title={empty} wrapTitle /> : null}
          {groups.flatMap(groupRows)}
        </ListGroup>
      ) : null}
    </>
  )
}
