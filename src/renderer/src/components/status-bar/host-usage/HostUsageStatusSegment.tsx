import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { useMemo, useState } from 'react'
import { Gauge, Network } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { formatMib } from '../../../../../shared/orchestration/hosts/host-resources-contract'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import {
  countAgentsStartedTodayOnHost,
  selectActiveUsageHostId,
  usageHostTarget
} from './host-usage-active-host'
import {
  formatHostRamShort,
  hostCpuLoadPercent
} from '../../../../../shared/orchestration/hosts/host-usage-numbers'
import { revealFleetHost } from './reveal-fleet-host'
import { useHostUsage } from './use-host-usage'
import { useHostAgents } from '../../fleet/use-host-agents'
import { HostUsageDetailList } from './HostUsageDetailList'
import { HostUsageFleetSections } from './HostUsageFleetSections'
import { useFleetDashboard } from '../../fleet/use-fleet-dashboard'
import { useFleetHistory } from '../../fleet/use-fleet-history'
import type { FleetHistory } from '../../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { fleetOffer } from '../../fleet/fleet-coordinators'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** CPU, RAM and disk of the host the focused workspace runs on; hidden when it reports none. */
export function HostUsageStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const hostId = useAppStore(selectActiveUsageHostId)
  const target = useMemo(() => usageHostTarget(hostId), [hostId])
  const contactKey = useAppStoreFields(['runtimeStatusByEnvironmentId'], (s) => {
    const status =
      target?.kind === 'environment'
        ? s.runtimeStatusByEnvironmentId.get(target.environmentId)
        : undefined
    return `${status?.connectionGeneration ?? 0}:${status?.hostContactEpoch ?? 0}`
  })
  const reading = useHostUsage(target, contactKey)
  const environmentName = useAppStoreFields(['runtimeEnvironments'], (s) =>
    target?.kind === 'environment'
      ? (s.runtimeEnvironments.find((env) => env.id === target.environmentId)?.name ?? null)
      : null
  )
  const fleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalFleetDashboard === true
  )
  const openFleetPage = appStoreActions.openFleetPage
  const coordinates = useAppStoreFields(['runtimeStatusByEnvironmentId'], (s) =>
    target?.kind === 'environment'
      ? fleetOffer(s.runtimeStatusByEnvironmentId.get(target.environmentId)) !== 'none'
      : fleetOn
  )
  // Why: read only while the details are open; the same host read the Fleet row shows.
  const hostAgents = useHostAgents(target, null, open)
  const agents = hostAgents.kind === 'agents' ? hostAgents.agents : null
  const startedToday = useAppStore((s) =>
    open && hostId ? countAgentsStartedTodayOnHost(s, hostId) : 0
  )

  if (!reading || !target) {
    return null
  }
  const res = reading.resources
  const cpu = hostCpuLoadPercent(res)
  const ram = formatHostRamShort(res)
  const hostName =
    environmentName ?? reading.machineName ?? t('statusBar.hostUsage.thisComputer', 'This computer')
  const cpuText =
    cpu === null ? null : t('statusBar.hostUsage.cpuShort', 'CPU {{value}}%', { value: cpu })
  const ramText = t('statusBar.hostUsage.ramShort', 'RAM {{value}}', { value: ram })
  const diskText =
    res.diskFreeMib === null
      ? null
      : t('statusBar.hostUsage.diskShort', '{{value}} free', { value: formatMib(res.diskFreeMib) })
  const summary = [cpuText, ramText, diskText].filter((part) => part !== null).join(' · ')
  const fleetHostId = target.kind === 'environment' ? target.environmentId : 'local'

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              data-host-usage-segment=""
              className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
              aria-label={t('statusBar.hostUsage.aria', 'Host usage on {{host}}: {{summary}}', {
                host: hostName,
                summary
              })}
            >
              <Gauge className="size-3 text-muted-foreground" />
              <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                {summary}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {t('statusBar.hostUsage.tooltip', 'Usage on {{host}}', { host: hostName })}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-2rem)] flex-col"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1.5 text-[11px] font-medium text-foreground">
          <Gauge className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{hostName}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
          {coordinates ? (
            <HostUsageFleet
              target={target}
              details={(history) => (
                <HostUsageDetailList
                  resources={res}
                  history={history}
                  agents={agents}
                  startedToday={startedToday}
                />
              )}
              onOpenHost={(environmentId) => {
                setOpen(false)
                openFleetPage(
                  target.kind === 'environment' && environmentName
                    ? { target, label: environmentName }
                    : { target }
                )
                revealFleetHost(environmentId)
              }}
            />
          ) : (
            <HostUsageDetailList
              resources={res}
              history={null}
              agents={agents}
              startedToday={startedToday}
            />
          )}
        </div>
        {fleetOn ? (
          <div className="shrink-0 border-t border-border px-2 py-1.5">
            <Button
              variant="ghost"
              size="xs"
              className="w-full justify-start"
              onClick={() => {
                setOpen(false)
                openFleetPage()
                revealFleetHost(fleetHostId)
              }}
            >
              <Network />
              {t('statusBar.hostUsage.openInFleet', 'Show in Fleet')}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

/** The coordinator's fleet and history, read once each time the details open. */
function HostUsageFleet({
  target,
  details,
  onOpenHost
}: {
  target: RuntimeClientTarget
  details: (history: FleetHistory | null) => React.JSX.Element
  onOpenHost: (environmentId: string) => void
}): React.JSX.Element {
  const { snapshot } = useFleetDashboard(target, false)
  const { history } = useFleetHistory(target, snapshot?.at ?? null, true)
  const data = useMemo(
    () => (snapshot ? { hosts: snapshot.hosts.items, pools: snapshot.pools.items, history } : null),
    [history, snapshot]
  )
  return (
    <>
      {details(history)}
      {data ? <HostUsageFleetSections data={data} onOpenHost={onOpenHost} /> : null}
    </>
  )
}
