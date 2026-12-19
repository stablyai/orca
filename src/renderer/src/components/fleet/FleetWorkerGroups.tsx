import { useAppStoreFields } from '@/store/use-app-store-keys'
import { Boxes, Monitor, MoreHorizontal, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  fleetGroupLoad,
  fleetHostName,
  type FleetWorkerEntry,
  type FleetWorkerGroup,
  type FleetWorkerTree
} from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import { fleetPoolManagerState } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { FleetDisclosure } from './FleetDisclosure'
import { FleetHostMetricBars } from './FleetHostMetricBars'
import { FLEET_STATE_DOT, FleetWorkerRemoveMenuItem } from './FleetWorkerRow'
import { fleetTargetKey } from './fleet-coordinators'
import type { FleetCoordinator } from './use-fleet-coordinator'

/** A coordinator's workers in two parts, VMs and machines then Kubernetes and pools, each grouped
 *  by machine or pool and each collapsible; renderEntry draws one worker (a compact row or a full
 *  card). Remote hosts only follow under Hosts, drawn by renderRemote, with no worker rows. */
export function FleetWorkerGroups({
  tree,
  coordinator,
  at,
  renderEntry,
  renderRemote,
  listClassName = 'space-y-1'
}: {
  tree: FleetWorkerTree
  /** Its key names each section's open state and matches a host chip's open. */
  coordinator: FleetCoordinator
  /** The snapshot's time, for a pool manager's bars. */
  at: string
  renderEntry: (entry: FleetWorkerEntry) => React.JSX.Element
  renderRemote?: (entry: FleetWorkerEntry) => React.JSX.Element
  listClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const coordinatorKey = coordinator.ref.key
  // A host chip opened Fleet on a host of this coordinator: the section holding it opens.
  const revealHostId = useAppStoreFields(['fleetView'], (s) =>
    fleetTargetKey(s.fleetView.target) === coordinatorKey ? s.fleetView.hostId : null
  )
  const revealSeq = useAppStoreFields(['fleetView'], (s) => s.fleetView.seq)
  const revealSeqOf = (groups: FleetWorkerGroup[]): number | null =>
    revealHostId !== null &&
    groups.some(
      (g) =>
        g.manager?.host.environmentId === revealHostId ||
        g.entries.some((e) => e.host.environmentId === revealHostId)
    )
      ? revealSeq
      : null
  const machineCount = tree.machines.reduce((n, g) => n + g.entries.length, 0)
  const pooledCount = tree.pooled.reduce((n, g) => n + g.entries.length, 0)
  return (
    <div className="space-y-3">
      <FleetWorkerPart
        expansionKey={`${coordinatorKey}:machines`}
        revealSeq={revealSeqOf(tree.machines)}
        icon={<Server className="size-3.5" />}
        title={t('fleet.tree.machines', 'VMs and machines ({{n}})', { n: machineCount })}
        empty={t('fleet.tree.noMachines', 'No machine works for this coordinator yet.')}
        groups={tree.machines}
        renderGroup={(group) => (
          <div key={group.key} className="space-y-1">
            {group.entries.length > 1 ? (
              <p className="text-xs text-muted-foreground">
                {t('fleet.tree.machine', '{{name}} · {{n}} servers on one machine', {
                  name: group.label,
                  n: group.entries.length
                })}
              </p>
            ) : null}
            <ul className={listClassName}>{group.entries.map(renderEntry)}</ul>
          </div>
        )}
      />
      <FleetWorkerPart
        expansionKey={`${coordinatorKey}:pooled`}
        revealSeq={revealSeqOf(tree.pooled)}
        icon={<Boxes className="size-3.5" />}
        title={t('fleet.tree.kubernetes', 'Kubernetes and pools ({{n}})', { n: pooledCount })}
        empty={t('fleet.tree.noPods', 'No pod or pool member works for this coordinator yet.')}
        groups={tree.pooled}
        renderGroup={(group) => (
          <FleetDisclosure
            key={group.key}
            expansionKey={`${coordinatorKey}:${group.key}`}
            revealSeq={revealSeqOf([group])}
            defaultOpen
            flush
            title={t('fleet.tree.pool', 'Pool {{name}} · {{n}} members · {{load}} running', {
              name: group.label,
              n: group.entries.length,
              load: fleetGroupLoad(group)
            })}
          >
            {group.manager ? (
              <FleetPoolManagerLine entry={group.manager} at={at} coordinator={coordinator} />
            ) : null}
            <ul className={listClassName}>{group.entries.map(renderEntry)}</ul>
          </FleetDisclosure>
        )}
      />
      {renderRemote && tree.remote.length > 0 ? (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Monitor className="size-3.5" />
            {t('fleet.tree.remoteHosts', 'Hosts, not workers ({{n}})', { n: tree.remote.length })}
          </h4>
          <ul className={listClassName}>{tree.remote.map(renderRemote)}</ul>
        </section>
      ) : null}
    </div>
  )
}

function FleetWorkerPart({
  expansionKey,
  revealSeq,
  icon,
  title,
  empty,
  groups,
  renderGroup
}: {
  expansionKey: string
  revealSeq: number | null
  icon: React.JSX.Element
  title: string
  empty: string
  groups: FleetWorkerGroup[]
  renderGroup: (group: FleetWorkerGroup) => React.JSX.Element
}): React.JSX.Element {
  return (
    <FleetDisclosure
      expansionKey={expansionKey}
      revealSeq={revealSeq}
      defaultOpen
      flush
      heading
      icon={icon}
      title={title}
    >
      {groups.length === 0 ? <p className="text-xs text-muted-foreground">{empty}</p> : null}
      {groups.map(renderGroup)}
    </FleetDisclosure>
  )
}

/** A pool's manager in one line under its pool: it runs the pool and takes no work. */
function FleetPoolManagerLine({
  entry,
  at,
  coordinator
}: {
  entry: FleetWorkerEntry
  at: string
  coordinator: FleetCoordinator
}): React.JSX.Element {
  const t = useTranslate()
  const { host } = entry
  const state = fleetPoolManagerState(t, entry)
  return (
    <div
      className="space-y-1 rounded-md border border-dashed border-border px-2 py-1.5"
      data-fleet-pool-manager={host.environmentId}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            entry.joined
              ? entry.joined.connected
                ? 'bg-status-success'
                : 'bg-muted-foreground/50'
              : (FLEET_STATE_DOT[host.leaseState ?? ''] ?? 'bg-muted-foreground/50')
          )}
          aria-hidden
        />
        <span className="shrink-0 font-medium">
          {t('fleet.tree.manager', 'Manager {{name}}', { name: fleetHostName(host) })}
        </span>
        {state ? <span className="truncate text-muted-foreground">· {state}</span> : null}
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('fleet.role.actions', 'Host actions for {{name}}', {
                name: fleetHostName(host)
              })}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <FleetWorkerRemoveMenuItem entry={entry} coordinator={coordinator} separated={false} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <FleetHostMetricBars host={host} at={at} slots={false} />
    </div>
  )
}
