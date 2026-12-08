import { useMemo, type ReactNode } from 'react'
import { View } from 'react-native'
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
  type FleetTranslate
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetGroupLoad,
  groupFleetWorkers,
  type FleetWorkerEntry,
  type FleetWorkerGroup
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-groups'
import {
  fleetUsageLine,
  fleetWorkersText
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-worker-text'
import {
  fleetAgentActivityLabel,
  fleetAgentsSummary,
  type FleetHostAgents
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-agents'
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

const AGENT_ROWS = 25

/** The Hosts tab as a tree: this coordinator and its room, its workers by machine and by pool,
 *  then the other coordinators this phone reads, each opening its own Fleet. */
export function MobileFleetWorkerTree({
  snapshot,
  hostName,
  joined,
  actions,
  sheets,
  others,
  onOpenCoordinator,
  agents,
  onOpenUsage,
  onOpenReclaim
}: {
  snapshot: FleetSnapshot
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
  const lowDisk = (host: FleetHost, name = host.name) =>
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
      <ListGroup>
        <ListRow
          title={fleetCoordinatorLabel(t, snapshot.coordinator, nowMs)}
          subtitle={
            self
              ? [
                  t('fleet.host.version', 'Orca {{version}}', {
                    version: self.facts?.appVersion ?? t('fleet.notAvailable', 'not available')
                  }),
                  agents ? fleetAgentsSummary(t, agents) : null,
                  fleetUsageLine(t, self),
                  fleetWorkersText(t, self)
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')
              : undefined
          }
          accessory={self ? lowDisk(self, hostName) : undefined}
          navigates={onOpenUsage !== null}
          onPress={onOpenUsage ? () => onOpenUsage({ id: 'local', name: hostName }) : undefined}
        />
        {onOpenReclaim ? (
          <ListRow
            title={t('fleet.action.freeUpSpace', 'Free up space…')}
            accent
            onPress={() => onOpenReclaim({ id: 'local', name: hostName })}
          />
        ) : null}
        {(agents?.agents ?? []).slice(0, AGENT_ROWS).map((agent) => (
          <ListRow
            key={agent.key}
            title={agent.title}
            subtitle={[agent.agent, agent.workspace || null, agent.bot]
              .filter((part): part is string => part !== null)
              .join(' · ')}
            value={fleetAgentActivityLabel(t, agent.activity)}
            valueColor={
              agent.activity === 'working'
                ? colors.statusGreen
                : agent.activity === 'waiting'
                  ? colors.statusAmber
                  : colors.textSecondary
            }
          />
        ))}
        {(agents?.agents.length ?? 0) > AGENT_ROWS ? (
          <ListRow
            title={t('fleet.agents.more', 'and {{n}} more', {
              n: (agents?.agents.length ?? 0) - AGENT_ROWS
            })}
          />
        ) : null}
      </ListGroup>
      <WorkerPart
        title={t('fleet.tree.machines', 'VMs and machines ({{n}})', {
          n: tree.machines.reduce((n, g) => n + g.entries.length, 0)
        })}
        empty={t('fleet.tree.noMachines', 'No machine works for this coordinator yet.')}
        groups={tree.machines}
        onOpen={open}
        lowDisk={lowDisk}
      />
      <WorkerPart
        title={t('fleet.tree.kubernetes', 'Kubernetes and pools ({{n}})', {
          n: tree.pooled.reduce((n, g) => n + g.entries.length, 0)
        })}
        empty={t('fleet.tree.noPods', 'No pod or pool member works for this coordinator yet.')}
        groups={tree.pooled}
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
                title={entry.host.name}
                subtitle={[
                  t('fleet.role.remoteLine', 'Remote host · not a fleet worker'),
                  fleetUsageLine(t, entry.host),
                  computerUseText(t, entry.host)
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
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

function WorkerPart({
  title,
  empty,
  groups,
  onOpen,
  lowDisk
}: {
  title: string
  empty: string
  groups: FleetWorkerGroup[]
  onOpen: (entry: FleetWorkerEntry) => void
  lowDisk: (host: FleetHost) => ReactNode
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <>
      <SectionHeader title={title} />
      <ListGroup>
        {groups.length === 0 ? <ListRow title={empty} wrapTitle /> : null}
        {groups.flatMap((group) => [
          ...(group.kind === 'pooled' || group.entries.length > 1
            ? [
                <ListRow
                  key={`${group.key}:head`}
                  title={
                    group.kind === 'pooled'
                      ? t('fleet.tree.pool', 'Pool {{name}} · {{n}} members · {{load}} running', {
                          name: group.label,
                          n: group.entries.length,
                          load: fleetGroupLoad(group)
                        })
                      : t('fleet.tree.machine', '{{name}} · {{n}} servers on one machine', {
                          name: group.label,
                          n: group.entries.length
                        })
                  }
                  wrapTitle
                />
              ]
            : []),
          ...group.entries.map((entry) => (
            <ListRow
              key={entry.host.environmentId}
              title={entry.host.name}
              subtitle={[
                fleetWorkersText(t, entry.host),
                fleetUsageLine(t, entry.host) ??
                  t('fleet.tree.noResources', 'no resources reported yet'),
                entry.host.fleetRole === 'stopping'
                  ? t('fleet.role.leaving', 'Leaving the fleet')
                  : null,
                computerUseText(t, entry.host),
                entry.joined && !entry.joined.connected
                  ? t('fleet.join.workers.offline', 'not connected')
                  : null
              ]
                .filter((part): part is string => part !== null)
                .join(' · ')}
              value={fleetHostStateLabel(t, entry.host)}
              valueColor={fleetStateColor(colors, entry.host)}
              accessory={lowDisk(entry.host)}
              navigates
              onPress={() => onOpen(entry)}
            />
          ))
        ])}
      </ListGroup>
    </>
  )
}
