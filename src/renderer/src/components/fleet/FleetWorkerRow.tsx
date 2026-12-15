import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useState } from 'react'
import { ChevronRight, MoreHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  fleetAge,
  fleetHostLastSeenAt,
  fleetHostStateLabel,
  fleetTrustChoice
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import type { FleetWorkerEntry } from '../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import {
  fleetHistorySummary,
  fleetHistoryWorkIn,
  fleetSummaryText
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-summary'
import { FleetHistorySection } from './FleetHistorySection'
import { useFleetHistoryView } from './fleet-history-context'
import { FleetHostWorkers } from './FleetHostWorkers'
import type { FleetCoordinator } from './use-fleet-coordinator'
import { fleetTargetKey, hostAgentsTarget } from './fleet-coordinators'
import { useHostAgents } from './use-host-agents'
import { FleetHostAgentList, useHostAgentsLine } from './FleetHostAgents'
import { FleetComputerUseBadge } from './FleetComputerUseBadge'
import { FleetHostRoleMenuItems } from './FleetHostRoleMenuItems'
import { FleetHostRemoveMenuItem } from './FleetHostRemoveDialog'
import { FleetHostMetricBars } from './FleetHostMetricBars'

export const FLEET_STATE_DOT: Record<string, string> = {
  live: 'bg-status-success',
  suspect: 'bg-status-warning',
  away: 'bg-muted-foreground',
  left: 'bg-muted-foreground/50',
  lost: 'bg-destructive'
}

// The last chip-asked reveal the user collapsed, so a remount does not reopen it.
let dismissedRevealSeq: number | null = null

/** One worker host under its coordinator: state, lease, room and load; expands to its workers. */
export function FleetWorkerRow({
  entry,
  coordinator,
  pairedIds
}: {
  entry: FleetWorkerEntry
  coordinator: FleetCoordinator
  pairedIds: ReadonlySet<string>
}): React.JSX.Element {
  const t = useTranslate()
  const { host, joined } = entry
  // The seq of the open that asked for this row (a host chip), which starts it expanded.
  const revealSeq = useAppStoreFields(['fleetView'], (s) =>
    s.fleetView.hostId === host.environmentId &&
    fleetTargetKey(s.fleetView.target) === coordinator.ref.key
      ? s.fleetView.seq
      : null
  )
  const [toggled, setToggled] = useState<{ seq: number | null; open: boolean } | null>(null)
  const open =
    toggled && toggled.seq === revealSeq
      ? toggled.open
      : revealSeq !== null && revealSeq !== dismissedRevealSeq
  const target = hostAgentsTarget(coordinator.ref.target, host.environmentId, pairedIds)
  // Read only while expanded; collapsed, the row keeps the snapshot's counts (and any last read).
  const agents = useHostAgents(target, coordinator.state.snapshot?.at ?? null, open)
  const agentsLine = useHostAgentsLine(agents)
  const history = useFleetHistoryView()
  const done = history?.history
    ? fleetHistoryWorkIn(history.history, { kind: 'host', environmentId: host.environmentId })
    : null
  const expandable =
    target !== null ||
    host.workers.length > 0 ||
    host.jobs.length > 0 ||
    host.drain !== null ||
    (done?.length ?? 0) > 0
  return (
    <li
      className="rounded-md border border-border/60 px-2 py-1.5"
      data-fleet-worker={host.environmentId}
    >
      <div className="flex items-center gap-2 text-xs">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
          aria-expanded={expandable ? open : undefined}
          disabled={!expandable}
          onClick={() => {
            if (open && revealSeq !== null) {
              dismissedRevealSeq = revealSeq
            }
            setToggled({ seq: revealSeq, open: !open })
          }}
        >
          <ChevronRight
            className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
              !expandable && 'invisible'
            )}
          />
          <span
            className={cn(
              'size-2 shrink-0 rounded-full',
              FLEET_STATE_DOT[host.leaseState ?? ''] ?? 'bg-muted-foreground/50'
            )}
            aria-hidden
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-medium">{host.name}</span>
              <span className="shrink-0 text-muted-foreground">
                {host.leaseState === null && agentsLine ? agentsLine : fleetHostStateLabel(t, host)}
                {' · '}
                {t('fleet.host.lastSeen', 'last seen {{age}}', {
                  age: fleetAge(t, fleetHostLastSeenAt(host), coordinator.nowMs)
                })}
              </span>
            </span>
            <span className="block truncate text-muted-foreground">
              {[
                host.leaseState !== null ? agentsLine : null,
                done && done.length > 0 && history
                  ? fleetSummaryText(t, fleetHistorySummary(done, history.nowMs))
                  : null,
                fleetTrustChoice(t, host.trust).label,
                host.facts?.resources
                  ? null
                  : t('fleet.tree.noResources', 'no resources reported yet'),
                joined && !joined.connected
                  ? t('fleet.join.workers.offline', 'not connected')
                  : null
              ]
                .filter((part): part is string => part !== null)
                .join(' · ')}
            </span>
          </span>
        </button>
        <FleetComputerUseBadge host={host} />
        {host.fleetRole === 'stopping' ? (
          <Badge variant="outline">{t('fleet.role.leaving', 'Leaving the fleet')}</Badge>
        ) : host.drain ? (
          <Badge variant="secondary">{t('fleet.host.draining', 'Draining')}</Badge>
        ) : null}
        <FleetWorkerMenu entry={entry} coordinator={coordinator} />
      </div>
      {coordinator.state.snapshot ? (
        <div className="pl-7">
          <FleetHostMetricBars host={host} at={coordinator.state.snapshot.at} />
        </div>
      ) : null}
      {open ? (
        <>
          <FleetHostAgentList
            state={agents}
            nowMs={coordinator.nowMs}
            expansionKey={`${coordinator.ref.key}:${host.environmentId}`}
          />
          <FleetHostWorkers
            host={host}
            actions={coordinator.actions}
            nowMs={coordinator.nowMs}
            expansionKey={`${coordinator.ref.key}:${host.environmentId}`}
          />
          <FleetHistorySection scope={{ kind: 'host', environmentId: host.environmentId }} />
        </>
      ) : null}
    </li>
  )
}

function FleetWorkerMenu({
  entry,
  coordinator
}: {
  entry: FleetWorkerEntry
  coordinator: FleetCoordinator
}): React.JSX.Element {
  const t = useTranslate()
  const { host } = entry
  const actions = coordinator.actions
  const away = host.lease?.awayExpected === true || host.leaseState === 'away'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('fleet.join.workers.actions', 'Worker actions for {{name}}', {
            name: host.name
          })}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.setAway(host, !away)}>
          {away ? t('fleet.action.markBack', 'Mark back') : t('fleet.action.markAway', 'Mark away')}
        </DropdownMenuItem>
        {host.drain ? (
          <DropdownMenuItem onSelect={() => actions.undrain(host)}>
            {t('fleet.action.undrain', 'Undrain')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => actions.askDrain(host)}>
            {t('fleet.action.drain', 'Drain…')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => actions.askBudget(host)}>
          {t('fleet.action.workerSettings', 'Worker settings…')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.askTrust(host)}>
          {t('fleet.action.trust', 'Trust…')}
        </DropdownMenuItem>
        <FleetHostRoleMenuItems host={host} actions={actions} />
        <FleetWorkerRemoveMenuItem entry={entry} coordinator={coordinator} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Remove: a joined worker through its join (which retires its link seat), any other host directly. */
export function FleetWorkerRemoveMenuItem({
  entry,
  coordinator,
  separated = true
}: {
  entry: FleetWorkerEntry
  coordinator: FleetCoordinator
  /** Set apart from the items above it. */
  separated?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { host, joined } = entry
  const dialogs = coordinator.join?.dialogs ?? null
  return joined && dialogs ? (
    <>
      {separated ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem
        variant="destructive"
        onSelect={() => dialogs.open({ kind: 'remove', worker: joined })}
      >
        {t('fleet.join.remove', 'Remove…')}
      </DropdownMenuItem>
    </>
  ) : (
    <FleetHostRemoveMenuItem host={host} actions={coordinator.actions} />
  )
}
