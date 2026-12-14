import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  fleetHostName,
  groupFleetWorkers,
  type FleetWorkerEntry,
  type FleetWorkerGroup
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import {
  fleetUsageLine,
  fleetWorkersText
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-worker-text'
import { hostResourceLevels } from '../../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import type { FleetHistory } from '../../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { fleetPoolManagerState } from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { fleetPoolMembersText } from '../../../../../shared/orchestration/fleet-dashboard/fleet-pool-members'
import type {
  FleetHost,
  FleetPool
} from '../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FLEET_STATE_DOT } from '../../fleet/FleetWorkerRow'
import { HostResourceBars } from '../../fleet/FleetHostMetricBars'
import { FleetScopeActivityStrip } from '../../fleet/FleetActivityStrip'
import { isHostUsageSectionOpen, setHostUsageSectionOpen } from './host-usage-fleet-expanded'

export type HostUsageFleetData = {
  hosts: readonly FleetHost[]
  pools: readonly FleetPool[]
  /** The coordinator's finished work; null until read or on an older coordinator. */
  history: FleetHistory | null
}

function useSectionOpen(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => isHostUsageSectionOpen(key))
  return [
    open,
    () => {
      setHostUsageSectionOpen(key, !open)
      setOpen(!open)
    }
  ]
}

function SectionToggle({
  open,
  onToggle,
  title,
  detail,
  indent = false
}: {
  open: boolean
  onToggle: () => void
  title: string
  detail?: string
  indent?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        'flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-accent/70',
        indent ? 'font-normal' : 'font-medium'
      )}
    >
      <ChevronRight
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform',
          open && 'rotate-90'
        )}
      />
      <span className="truncate text-foreground">{title}</span>
      {detail ? <span className="ml-auto shrink-0 text-muted-foreground">{detail}</span> : null}
    </button>
  )
}

function WorkerHostRow({
  entry,
  history,
  onOpen
}: {
  entry: FleetWorkerEntry
  history: FleetHistory | null
  onOpen: (environmentId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { host } = entry
  const resources = host.facts?.resources ?? null
  const workers = fleetWorkersText(t, host)
  const noResources = t('fleet.tree.noResources', 'no resources reported yet')
  // Why: the whole card opens the host; the name button carries it for the keyboard.
  return (
    <li
      className="flex cursor-pointer flex-col gap-1 rounded px-1 py-1 hover:bg-accent/70"
      onClick={() => onOpen(host.environmentId)}
      data-host-usage-host={host.environmentId}
    >
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-1.5 text-left"
        aria-label={[host.name, workers, fleetUsageLine(t, host) ?? noResources].join(' · ')}
      >
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            FLEET_STATE_DOT[host.leaseState ?? ''] ?? 'bg-muted-foreground/50'
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-foreground">{host.name}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{workers}</span>
      </button>
      {resources ? (
        <HostResourceBars levels={hostResourceLevels(resources)} />
      ) : (
        <span className="text-muted-foreground">{noResources}</span>
      )}
      {history ? (
        <FleetScopeActivityStrip
          history={history}
          scope={{ kind: 'host', environmentId: host.environmentId }}
        />
      ) : null}
    </li>
  )
}

/** A pool's manager: its name, state and room, never a worker of the pool; opens it in Fleet. */
function PoolManagerRow({
  entry,
  onOpen
}: {
  entry: FleetWorkerEntry
  onOpen: (environmentId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { host } = entry
  const resources = host.facts?.resources ?? null
  const state = fleetPoolManagerState(t, entry)
  const title = t('fleet.tree.manager', 'Manager {{name}}', { name: fleetHostName(host) })
  // Why: the whole card opens the host; the name button carries it for the keyboard.
  return (
    <li
      className="flex cursor-pointer flex-col gap-1 rounded px-1 py-1 hover:bg-accent/70"
      onClick={() => onOpen(host.environmentId)}
      data-host-usage-pool-manager={host.environmentId}
    >
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-1.5 text-left"
        aria-label={[title, state].filter(Boolean).join(' · ')}
      >
        <span className="min-w-0 flex-1 truncate text-foreground">{title}</span>
        {state ? <span className="shrink-0 text-muted-foreground">{state}</span> : null}
      </button>
      {resources ? <HostResourceBars levels={hostResourceLevels(resources)} /> : null}
    </li>
  )
}

function PoolGroup({
  group,
  data,
  onOpen
}: {
  group: FleetWorkerGroup
  data: HostUsageFleetData
  onOpen: (environmentId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, toggle] = useSectionOpen(`pool:${group.label}`)
  const pool = data.pools.find((p) => p.pool.name === group.label)
  const detail = pool
    ? fleetPoolMembersText(t, pool, data.hosts)
    : t('statusBar.hostUsage.poolMembers', '{{n}} members', { n: group.entries.length })
  return (
    <li>
      <SectionToggle open={open} onToggle={toggle} title={group.label} detail={detail} indent />
      {open ? (
        <ul className="ml-3">
          {group.manager ? <PoolManagerRow entry={group.manager} onOpen={onOpen} /> : null}
          {group.entries.map((entry) => (
            <WorkerHostRow
              key={entry.host.environmentId}
              entry={entry}
              history={data.history}
              onOpen={onOpen}
            />
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/** A coordinator's fleet in the host usage popover: its machines and its pools, each collapsible;
 *  nothing when it has no fleet workers. */
export function HostUsageFleetSections({
  data,
  onOpenHost
}: {
  data: HostUsageFleetData
  onOpenHost: (environmentId: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const tree = useMemo(() => groupFleetWorkers(data.hosts, data.pools, []), [data])
  const [machinesOpen, toggleMachines] = useSectionOpen('machines')
  const [poolsOpen, togglePools] = useSectionOpen('pools')
  const workers = tree.machines.flatMap((group) => group.entries)
  if (workers.length === 0 && tree.pooled.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-0.5 border-t border-border px-2 py-1.5 text-[11px]">
      {workers.length > 0 ? (
        <section>
          <SectionToggle
            open={machinesOpen}
            onToggle={toggleMachines}
            title={t('fleet.tree.machines', 'VMs and machines ({{n}})', { n: workers.length })}
          />
          {machinesOpen ? (
            <ul className="ml-3">
              {workers.map((entry) => (
                <WorkerHostRow
                  key={entry.host.environmentId}
                  entry={entry}
                  history={data.history}
                  onOpen={onOpenHost}
                />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {tree.pooled.length > 0 ? (
        <section>
          <SectionToggle
            open={poolsOpen}
            onToggle={togglePools}
            title={t('statusBar.hostUsage.pools', 'Pools ({{n}})', { n: tree.pooled.length })}
          />
          {poolsOpen ? (
            <ul className="ml-3">
              {tree.pooled.map((group) => (
                <PoolGroup key={group.key} group={group} data={data} onOpen={onOpenHost} />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
