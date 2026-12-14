import { MoreHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../shared/orchestration/hosts/host-resources-contract'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetAge,
  fleetHostLastSeenAt,
  fleetTrustChoice,
  fleetHostStateLabel,
  fleetHostStateReason
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { FleetMeter } from './FleetMeter'
import { FleetHostWorkers } from './FleetHostWorkers'
import { FleetHistorySection } from './FleetHistorySection'
import type { FleetActions } from './use-fleet-actions'
import { FleetComputerUseBadge } from './FleetComputerUseBadge'
import { FleetLowDiskBadge } from './FleetLowDiskBadge'
import { FleetHostRoleMenuItems } from './FleetHostRoleMenuItems'
import { FleetHostRemoveMenuItem } from './FleetHostRemoveDialog'

const STATE_DOT: Record<string, string> = {
  live: 'bg-status-success',
  suspect: 'bg-status-warning',
  away: 'bg-muted-foreground',
  left: 'bg-muted-foreground/50',
  lost: 'bg-destructive'
}

export function FleetHostCard({
  host,
  nowMs,
  actions,
  selfLabel = null,
  details,
  onRemove,
  agentsLine = null,
  expansionKey,
  children
}: {
  host: FleetHost
  nowMs: number
  actions: FleetActions
  /** The coordinator's name when it is a paired server, not this computer. */
  selfLabel?: string | null
  /** More facts for its subtitle, such as its pool or machine. */
  details?: string[]
  /** Set for a joined worker: retires it and revokes its credentials. */
  onRemove?: () => void
  /** What runs there, as the host itself lists it; replaces the placed-workers state when no lease is kept. */
  agentsLine?: string | null
  /** Names the host under its coordinator, so its open lists stay open while the app runs. */
  expansionKey: string
  /** The host's own agents list, under its meters. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const na = t('fleet.notAvailable', 'not available')
  const res = host.facts?.resources ?? null
  const room = host.room
  const reason = fleetHostStateReason(t, host)
  const budgetRam = room?.policy.workerRamMib ?? null
  const isSelf = host.environmentId === 'local'
  return (
    <section
      className="rounded-lg border border-border p-3"
      aria-label={host.name}
      data-fleet-host={host.environmentId}
    >
      <header className="flex items-start gap-2">
        <span
          className={cn(
            'mt-1.5 size-2 shrink-0 rounded-full',
            STATE_DOT[host.leaseState ?? ''] ?? 'bg-muted-foreground/50'
          )}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="truncate text-sm font-semibold">
              {isSelf
                ? (selfLabel ?? t('fleet.coordinator.selfTitle', 'This coordinator'))
                : host.name}
            </h3>
            <span className="text-xs text-muted-foreground">
              {host.leaseState === null && agentsLine ? agentsLine : fleetHostStateLabel(t, host)}
              {host.leaseState !== null && agentsLine ? ` · ${agentsLine}` : ''}
              {reason ? ` · ${reason}` : ''}
              {' · '}
              {t('fleet.host.lastSeen', 'last seen {{age}}', {
                age: fleetAge(t, fleetHostLastSeenAt(host), nowMs)
              })}
            </span>
            <FleetComputerUseBadge host={host} />
            <FleetLowDiskBadge host={host} isSelfThisComputer={isSelf && selfLabel === null} />
            {host.fleetRole === 'stopping' ? (
              <Badge variant="outline">{t('fleet.role.leaving', 'Leaving the fleet')}</Badge>
            ) : host.drain ? (
              <Badge variant="secondary">{t('fleet.host.draining', 'Draining')}</Badge>
            ) : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {[
              host.hostClass,
              fleetTrustChoice(t, host.trust).label,
              ...Object.entries(host.labels).map(([k, v]) => `${k}=${v}`),
              t('fleet.host.version', 'Orca {{version}}', {
                version: host.facts?.appVersion ?? na
              }),
              ...(details ?? [])
            ].join(' · ')}
          </p>
        </div>
        {isSelf ? null : <FleetHostMenu host={host} actions={actions} onRemove={onRemove} />}
      </header>
      <div className="mt-3 space-y-1.5">
        <FleetMeter
          label={t('fleet.host.workerRam', 'Worker RAM')}
          used={room?.committedRamMib ?? null}
          limit={budgetRam}
          text={
            room
              ? budgetRam !== null
                ? t('fleet.host.ofBudget', '{{used}} of {{limit}}', {
                    used: formatMib(room.committedRamMib),
                    limit: formatMib(budgetRam)
                  })
                : t('fleet.host.noBudget', '{{used}}, no budget set', {
                    used: formatMib(room.committedRamMib)
                  })
              : na
          }
        />
        <FleetMeter
          label={t('fleet.host.freeRam', 'Free RAM')}
          used={res ? res.ramTotalMib - res.ramAvailableMib : null}
          limit={res?.ramTotalMib ?? null}
          text={
            res
              ? t('fleet.host.freeOf', '{{free}} free of {{total}}', {
                  free: formatMib(res.ramAvailableMib),
                  total: formatMib(res.ramTotalMib)
                })
              : na
          }
        />
        <FleetMeter
          label={t('fleet.host.cpu', 'CPU')}
          used={res?.load1 ?? null}
          limit={res?.cpuCount ?? null}
          text={
            res
              ? t('fleet.host.cpuText', 'load {{load}} on {{cpus}} CPUs', {
                  load: res.load1?.toFixed(1) ?? na,
                  cpus: res.cpuCount
                })
              : na
          }
        />
        <FleetMeter
          label={t('fleet.host.disk', 'Disk free')}
          used={null}
          limit={null}
          text={res && res.diskFreeMib !== null ? formatMib(res.diskFreeMib) : na}
        />
        <FleetMeter
          label={t('fleet.host.workers', 'Workers')}
          used={host.load}
          limit={host.maxWorkers}
          text={
            host.maxWorkers !== null
              ? t('fleet.host.workersOf', '{{n}} of {{max}}', {
                  n: host.load,
                  max: host.maxWorkers
                })
              : String(host.load)
          }
        />
      </div>
      {children}
      <FleetHostWorkers host={host} actions={actions} nowMs={nowMs} expansionKey={expansionKey} />
      <FleetHistorySection scope={{ kind: 'host', environmentId: host.environmentId }} />
    </section>
  )
}

function FleetHostMenu({
  host,
  actions,
  onRemove
}: {
  host: FleetHost
  actions: FleetActions
  onRemove?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const away = host.lease?.awayExpected === true || host.leaseState === 'away'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={t('fleet.host.actions', 'Host actions')}>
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
        {onRemove ? (
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            {t('fleet.join.remove', 'Remove…')}
          </DropdownMenuItem>
        ) : (
          <FleetHostRemoveMenuItem host={host} actions={actions} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
