import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { fleetAge } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  groupFleetWorkers,
  type FleetWorkerEntry
} from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import type { FleetSnapshot } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { FleetTranslate } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  hostAgentsTarget,
  usePairedEnvironmentIds,
  type FleetCoordinatorRef
} from './fleet-coordinators'
import { useHostAgents } from './use-host-agents'
import { FleetHostAgentList, useHostAgentsLine } from './FleetHostAgents'
import type { FleetCoordinator } from './use-fleet-coordinator'
import { FleetPoolCard } from './FleetPoolCard'
import { FleetHostCard } from './FleetHostCard'
import { FleetWorkerGroups } from './FleetWorkerGroups'
import { FleetRemoteHostRow } from './FleetRemoteHostRow'
import { FleetRegisterWorkerMenu } from './FleetRegisterWorkerMenu'
import { FleetProjectLimits } from './FleetProjectLimits'
import { FleetSectionError } from './FleetSectionError'
import { JoinablePoolCard } from './worker-join/JoinablePoolCard'
import { WorkerJoinLinksList } from './worker-join/WorkerJoinLinksList'

function workerDetails(t: FleetTranslate, entry: FleetWorkerEntry, nowMs: number): string[] {
  const { joined, pool, host } = entry
  const machine = host.facts?.machineName ?? null
  return [
    pool ? t('fleet.join.workers.pool', 'pool {{name}}', { name: pool }) : null,
    machine && machine !== host.name
      ? t('fleet.tree.onMachine', 'on {{name}}', { name: machine })
      : null,
    joined
      ? joined.connected
        ? t('fleet.join.workers.connected', 'connected')
        : t('fleet.join.workers.offline', 'not connected')
      : null,
    joined
      ? t('fleet.join.workers.joined', 'joined {{age}}', {
          age: fleetAge(t, joined.joinedAt, nowMs)
        })
      : null
  ].filter((part): part is string => part !== null)
}

/** The selected coordinator's pools and a full view of its workers, with Register worker. */
export function FleetPoolsTab({
  coordinator,
  snapshot,
  coordinators,
  onSelect
}: {
  coordinator: FleetCoordinator
  snapshot: FleetSnapshot
  coordinators: FleetCoordinatorRef[]
  onSelect: (ref: FleetCoordinatorRef) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { actions, nowMs, join } = coordinator
  const joinablePools = join?.join.pools.items ?? []
  const joined = join?.join.workers.items
  const tree = useMemo(
    () => groupFleetWorkers(snapshot.hosts.items, snapshot.pools.items, joined ?? []),
    [joined, snapshot]
  )
  const removeOf = (entry: FleetWorkerEntry): (() => void) | undefined => {
    const worker = entry.joined
    return worker && join ? () => join.dialogs.open({ kind: 'remove', worker }) : undefined
  }
  const pairedIds = usePairedEnvironmentIds()
  const selfName = t('fleet.coordinator.selfTitle', 'This coordinator')
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {t('fleet.pools.coordinator', 'Coordinator')}
        </span>
        <Select
          value={coordinator.ref.key}
          onValueChange={(key) => {
            const next = coordinators.find((c) => c.key === key)
            if (next) {
              onSelect(next)
            }
          }}
        >
          <SelectTrigger size="sm" aria-label={t('fleet.pools.coordinator', 'Coordinator')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {coordinators.map((c) => (
              <SelectItem key={c.key} value={c.key}>
                {c.label ?? selfName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex-1" />
        {join ? <FleetRegisterWorkerMenu dialogs={join.dialogs} /> : null}
      </div>
      <FleetSectionError error={snapshot.pools.error} />
      <FleetSectionError error={join?.join.pools.error} />
      {join
        ? joinablePools.map((details) => (
            <JoinablePoolCard
              key={details.pool.name}
              details={details}
              join={join.join}
              dialogs={join.dialogs}
            />
          ))
        : null}
      {snapshot.pools.items.length === 0 && joinablePools.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'fleet.pools.empty',
            'No pools. A pool grows and suspends hosts on demand, for example Kubernetes pods.'
          )}
        </p>
      ) : null}
      {snapshot.pools.items.map((pool) => (
        <FleetPoolCard
          key={pool.pool.name}
          pool={pool}
          hosts={snapshot.hosts.items}
          nowMs={nowMs}
          actions={actions}
        />
      ))}
      <section className="space-y-2" data-fleet-worker-details>
        <h3 className="text-sm font-semibold">
          {t('fleet.pools.workersOf', 'Workers of {{name}}', {
            name: coordinator.ref.label ?? selfName
          })}
        </h3>
        <FleetSectionError error={join?.join.workers.error} />
        <FleetWorkerGroups
          tree={tree}
          coordinator={coordinator}
          at={snapshot.at}
          listClassName="space-y-2"
          renderEntry={(entry) => (
            <li key={entry.host.environmentId}>
              <FleetWorkerCard
                entry={entry}
                coordinator={coordinator}
                pairedIds={pairedIds}
                details={workerDetails(t, entry, nowMs)}
                onRemove={removeOf(entry)}
              />
            </li>
          )}
          renderRemote={(entry) => (
            <FleetRemoteHostRow key={entry.host.environmentId} entry={entry} actions={actions} />
          )}
        />
        {join ? <WorkerJoinLinksList join={join.join} nowMs={nowMs} /> : null}
      </section>
      <FleetSectionError error={snapshot.projects.error} />
      <FleetProjectLimits projects={snapshot.projects.items} actions={actions} />
    </>
  )
}

/** One worker in full, with what its own runtime says runs there when this client can ask it. */
function FleetWorkerCard({
  entry,
  coordinator,
  pairedIds,
  details,
  onRemove
}: {
  entry: FleetWorkerEntry
  coordinator: FleetCoordinator
  pairedIds: ReadonlySet<string>
  details: string[]
  onRemove: (() => void) | undefined
}): React.JSX.Element {
  const target = hostAgentsTarget(coordinator.ref.target, entry.host.environmentId, pairedIds)
  const agents = useHostAgents(target, coordinator.state.snapshot?.at ?? null)
  const agentsLine = useHostAgentsLine(agents)
  return (
    <FleetHostCard
      host={entry.host}
      nowMs={coordinator.nowMs}
      actions={coordinator.actions}
      details={details}
      onRemove={onRemove}
      agentsLine={agentsLine}
      expansionKey={`${coordinator.ref.key}:${entry.host.environmentId}`}
    >
      <FleetHostAgentList
        state={agents}
        nowMs={coordinator.nowMs}
        expansionKey={`${coordinator.ref.key}:${entry.host.environmentId}`}
      />
    </FleetHostCard>
  )
}
