import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { fleetCoordinatorLabel } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { groupFleetWorkers } from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import { FLEET_SNAPSHOT_UNREADABLE } from './use-fleet-dashboard'
import type { FleetCoordinator } from './use-fleet-coordinator'
import { usePairedEnvironmentIds, type FleetCoordinatorRef } from './fleet-coordinators'
import { FleetWorkerGroups } from './FleetWorkerGroups'
import { FleetWorkerRow } from './FleetWorkerRow'
import { FleetRemoteHostRow } from './FleetRemoteHostRow'
import { FleetHistorySection } from './FleetHistorySection'
import { FleetHostWorkers } from './FleetHostWorkers'
import { FleetHostMetricBars } from './FleetHostMetricBars'
import { FleetHostAgentList, useHostAgentsLine } from './FleetHostAgents'
import { useHostAgents } from './use-host-agents'

/** One remote Orca server at the top of the Hosts tree: its own room, then its workers. */
export function FleetCoordinatorNode({
  coordinator,
  open,
  onToggle,
  onShowPools
}: {
  coordinator: FleetCoordinator
  open: boolean
  onToggle: () => void
  onShowPools: (ref: FleetCoordinatorRef) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { state, ref, nowMs } = coordinator
  const agents = useHostAgents(ref.target, state.snapshot?.at ?? null)
  const agentsLine = useHostAgentsLine(agents)
  const pairedIds = usePairedEnvironmentIds()
  const snapshot = state.snapshot
  const self = snapshot?.hosts.items.find((h) => h.environmentId === COORDINATOR_HOST_ID) ?? null
  const joined = coordinator.join?.join.workers.items
  const tree = useMemo(
    () =>
      snapshot ? groupFleetWorkers(snapshot.hosts.items, snapshot.pools.items, joined ?? []) : null,
    [joined, snapshot]
  )
  const name = ref.label ?? t('fleet.coordinator.selfTitle', 'This coordinator')
  const error =
    state.error === null
      ? null
      : state.error === FLEET_SNAPSHOT_UNREADABLE
        ? t('fleet.tree.unreadable', 'answers in a form this Orca cannot read')
        : t('fleet.tree.unreachable', 'not answering: {{reason}}', { reason: state.error })
  const detail = self
    ? [
        t('fleet.host.version', 'Orca {{version}}', {
          version: self.facts?.appVersion ?? t('fleet.notAvailable', 'not available')
        }),
        agentsLine,
        self.facts?.resources ? null : t('fleet.tree.noResources', 'no resources reported yet')
      ]
        .filter((part): part is string => part !== null)
        .join(' · ')
    : null
  return (
    <section
      className="rounded-lg border border-border p-3"
      aria-label={name}
      data-fleet-coordinator={ref.key}
    >
      <header className="flex items-start gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
          aria-expanded={open}
          onClick={onToggle}
        >
          <ChevronRight
            className={cn(
              'mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90'
            )}
          />
          <span
            className={cn(
              'mt-1.5 size-2 shrink-0 rounded-full',
              error ? 'bg-destructive' : snapshot ? 'bg-status-success' : 'bg-muted-foreground/50'
            )}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="truncate text-sm font-semibold">{name}</span>
              <span className="text-xs text-muted-foreground">
                {snapshot
                  ? fleetCoordinatorLabel(t, snapshot.coordinator, nowMs)
                  : (error ?? t('fleet.page.loading', 'Reading the fleet…'))}
              </span>
            </span>
            {detail ? (
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{detail}</span>
            ) : null}
            {snapshot && error ? (
              <span role="alert" className="mt-0.5 block text-xs text-destructive">
                {error}
              </span>
            ) : null}
          </span>
        </button>
        <Button size="xs" variant="ghost" onClick={() => onShowPools(ref)}>
          {t('fleet.tree.showPools', 'Pools and workers')}
        </Button>
      </header>
      {self && snapshot ? (
        <div className="pl-10">
          <FleetHostMetricBars host={self} at={snapshot.at} />
        </div>
      ) : null}
      {open && tree && snapshot ? (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <FleetHostAgentList state={agents} nowMs={nowMs} expansionKey={`${ref.key}:local`} />
          {self ? (
            <FleetHostWorkers
              host={self}
              actions={coordinator.actions}
              nowMs={nowMs}
              expansionKey={`${ref.key}:local`}
            />
          ) : null}
          <FleetHistorySection scope={{ kind: 'host', environmentId: 'local' }} />
          <FleetWorkerGroups
            tree={tree}
            coordinator={coordinator}
            at={snapshot.at}
            renderEntry={(entry) => (
              <FleetWorkerRow
                key={entry.host.environmentId}
                entry={entry}
                coordinator={coordinator}
                pairedIds={pairedIds}
              />
            )}
            renderRemote={(entry) => (
              <FleetRemoteHostRow
                key={entry.host.environmentId}
                entry={entry}
                actions={coordinator.actions}
              />
            )}
          />
        </div>
      ) : null}
    </section>
  )
}
