import React from 'react'
import { AlertTriangle, Ellipsis, RefreshCw, RotateCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { MemorySnapshot } from '#shared/diagnostics/process-stats-types'
import type { DaemonActionsApi } from '../../../shared/useDaemonActions'
import { formatMemoryCompact } from './resource-usage-metrics'
import type { ResourceOwnerSplit } from './resource-owner-split'
import { resourceOwnerLabels, type ResourceOwnerKey } from './resource-owner-labels'
import { UNKNOWN_MEMORY_STYLE } from './resource-usage-host-notice-row'

/** The header's trailing actions beside the tabs: stale status, Refresh, and a menu for the daemon actions. */
export function renderResourceUsagePopoverHeaderActions(
  {
    daemonActions,
    onRefresh,
    stale,
    staleSince,
    serverShown = false,
    beforeMenu
  }: {
    daemonActions: DaemonActionsApi
    serverShown?: boolean
    beforeMenu?: React.ReactNode
    onRefresh?: () => void
    /** The terminal list failed to refresh while memory numbers stayed live; Refresh retries it. */
    stale: boolean
    /** The terminal list's last good read, as a display time. */
    staleSince: string | null
  },
  t: Translate = translate
): React.JSX.Element {
  const refreshLabel = t('resourceManager.refresh', 'Refresh')
  const moreLabel = t('resourceManager.moreActions', 'More actions')
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {stale && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="status"
              tabIndex={0}
              className="mr-1.5 inline-flex items-center gap-1.5 rounded-sm text-2xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-status-warning" aria-hidden />
              {t('resourceManager.stale', 'Stale')}
              <span className="sr-only">
                {t(
                  'auto.components.status.bar.ResourceUsageStatusSegment.e7cf14ec78',
                  'Terminal sessions unavailable. The list may be stale.'
                )}
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="max-w-[240px]">
            <div>
              {t(
                'auto.components.status.bar.ResourceUsageStatusSegment.e7cf14ec78',
                'Terminal sessions unavailable. The list may be stale.'
              )}
            </div>
            {staleSince && (
              <div>
                {t('resourceManager.pty.observedTime', 'Last observed {{time}}', {
                  time: staleSince
                })}
              </div>
            )}
          </TooltipContent>
        </Tooltip>
      )}
      {onRefresh && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={onRefresh}
              aria-label={refreshLabel}
            >
              <RefreshCw className="size-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>
            {refreshLabel}
          </TooltipContent>
        </Tooltip>
      )}
      {beforeMenu}
      {/* A browser client has no local daemon or sessions to act on. */}
      {!isPairedWebClientWindow() && (
        <DropdownMenu modal={false}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost-muted-disclosure"
                  size="icon-xs"
                  className="-mr-[5px]"
                  aria-label={moreLabel}
                >
                  <Ellipsis className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {moreLabel}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" sideOffset={4} className="w-max min-w-48">
            <DropdownMenuItem
              disabled={daemonActions.isBusy}
              onSelect={() => daemonActions.setPending('restart')}
            >
              <RotateCw className="size-3.5" />
              {t('resourceManager.restartLocalMenu', 'Restart local daemon…')}
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={daemonActions.isBusy}
              onSelect={() => daemonActions.setPending('killAll')}
            >
              <Trash2 className="size-3.5" />
              {serverShown
                ? t('resourceManager.killAllLocalSessionsMenu', 'Kill all local sessions…')
                : t('resourceManager.killAllSessionsMenu', 'Kill all sessions…')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

export function renderDaemonUnreachableBanner(
  {
    daemonActions
  }: {
    daemonActions: DaemonActionsApi
  },
  t: Translate = translate
): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 border-b border-border bg-yellow-500/10 px-3 py-2 text-[11px] text-foreground">
      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-yellow-500" />
      <div className="flex-1">
        <div className="font-medium">
          {t(
            'auto.components.status.bar.ResourceUsageStatusSegment.f8e0d794b4',
            'Daemon is not responding'
          )}
        </div>
        <div className="text-muted-foreground">
          {t(
            'auto.components.status.bar.ResourceUsageStatusSegment.f85af9cda6',
            'Resource snapshots and terminal sessions are unavailable.'
          )}
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={() => daemonActions.setPending('restart')}
        disabled={daemonActions.isBusy}
      >
        <RotateCw className="mr-1 size-3" />
        {t('auto.components.status.bar.ResourceUsageStatusSegment.93b0de3c21', 'Restart')}
      </Button>
    </div>
  )
}

const OWNER_SWATCH_CLS = {
  orca: 'bg-blue-500 dark:bg-blue-400',
  browsers: 'bg-violet-500 dark:bg-violet-400',
  agents: 'bg-teal-500 dark:bg-teal-400',
  yourProcesses: 'bg-foreground/45',
  teammates: 'bg-fuchsia-500 dark:bg-fuchsia-400'
} as const

function visibleOwners(split: ResourceOwnerSplit): readonly ResourceOwnerKey[] {
  const owners: ResourceOwnerKey[] = ['orca']
  if (split.browsers) {
    owners.push('browsers')
  }
  owners.push('agents', 'yourProcesses')
  if (split.teammates) {
    owners.push('teammates')
  }
  return owners
}

function OwnerSwatch({ owner }: { owner: ResourceOwnerKey }): React.JSX.Element {
  return (
    <span
      className={cn('inline-block size-2 shrink-0 rounded-sm', OWNER_SWATCH_CLS[owner])}
      aria-hidden
    />
  )
}

function safeBytes(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function getResourceMemoryBar(split: ResourceOwnerSplit, hostTotalMemory?: number) {
  const orca = safeBytes(split.orca.memory)
  const browsers = safeBytes(split.browsers?.memory)
  const agents = safeBytes(split.agents.memory)
  const yourProcesses = safeBytes(split.yourProcesses.memory)
  const teammates = safeBytes(split.teammates?.memory)
  const trackedBytes = orca + browsers + agents + yourProcesses + teammates
  const hostBytes = safeBytes(hostTotalMemory)
  // Shared pages can make the tracked sum exceed physical RAM.
  const scale = Math.max(hostBytes, trackedBytes) || 1
  const orcaPct = (orca / scale) * 100
  const browsersPct = Math.min(100 - orcaPct, (browsers / scale) * 100)
  const agentsPct = Math.min(100 - (orcaPct + browsersPct), (agents / scale) * 100)
  const otherPct = Math.min(
    100 - (orcaPct + browsersPct + agentsPct),
    (yourProcesses / scale) * 100
  )
  const teammatesPct = Math.min(
    100 - (orcaPct + browsersPct + agentsPct + otherPct),
    (teammates / scale) * 100
  )
  return {
    trackedBytes,
    hostBytes,
    widths: {
      orca: orcaPct,
      browsers: browsersPct,
      agents: agentsPct,
      yourProcesses: otherPct,
      teammates: teammatesPct
    }
  }
}

function renderSystemPtys(
  { used, limit, tracked }: NonNullable<MemorySnapshot['systemPtys']>,
  t: Translate
): React.JSX.Element {
  const free = Math.max(0, limit - used)
  const critical = free <= limit * 0.05
  const low = free <= limit * 0.1
  return (
    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
      <span
        role="status"
        className={cn(
          'inline-flex min-w-0 items-center gap-1 font-medium wrap-anywhere',
          critical ? 'text-destructive' : low ? 'text-status-warning-text' : 'text-foreground'
        )}
      >
        {low && <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />}
        {critical
          ? t('resourceManager.systemPtysCritical', 'System PTYs critical')
          : low
            ? t('resourceManager.systemPtysLow', 'Low on system PTYs')
            : t('resourceManager.systemPtys', 'System PTYs')}
      </span>
      <span className="ml-auto min-w-0 text-right wrap-anywhere text-muted-foreground">
        {t(
          'resourceManager.systemPtyCounts',
          '{{free}} of {{limit}} unused · Orca tracks {{tracked}}',
          {
            free,
            limit,
            tracked
          }
        )}
      </span>
    </div>
  )
}

const UNKNOWN_SPLIT: ResourceOwnerSplit = {
  orca: { memory: 0 },
  agents: { memory: 0 },
  yourProcesses: { memory: 0 }
}

export function renderResourceUsageSummary(
  {
    ownerSplit,
    hostTotalMemory,
    systemPtys,
    commitBadgeLabel,
    commitToneClass,
    agentsUnknown = false,
    unknownReason
  }: {
    /** Null when the shown server can't be sampled: same layout, every value unknown. */
    ownerSplit: ResourceOwnerSplit | null
    hostTotalMemory?: number
    systemPtys?: MemorySnapshot['systemPtys']
    commitBadgeLabel: string | null
    commitToneClass: string | null
    /** The server predates sending agents, so its Agents value is unknown, not zero. */
    agentsUnknown?: boolean
    unknownReason?: string
  },
  t: Translate = translate
): React.JSX.Element {
  const labels = resourceOwnerLabels(t)
  const split = ownerSplit ?? UNKNOWN_SPLIT
  const owners = visibleOwners(split)
  const { trackedBytes, hostBytes, widths } = getResourceMemoryBar(split, hostTotalMemory)
  const trackedLabel = ownerSplit ? formatMemoryCompact(trackedBytes) : '—'
  const hostTotalLabel =
    ownerSplit && hostBytes > 0 ? formatMemoryCompact(hostBytes, 'capacity') : null
  const privateLabel = t(
    'resourceManager.owner.privateBytes',
    'Committed by Orca, browser, agents and terminals'
  )
  return (
    <div className="shrink-0 border-b border-border px-3 py-2.5 text-xs tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="min-w-0 font-medium text-foreground wrap-anywhere">
          {t('resourceManager.memory', 'Memory')}
        </span>
        <span
          className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground"
          aria-hidden={hostTotalLabel !== null}
        >
          <span className="text-foreground">{trackedLabel}</span>
          {hostTotalLabel ? ` / ${hostTotalLabel}` : null}
        </span>
        {!ownerSplit && unknownReason && <span className="sr-only">{unknownReason}</span>}
        {hostTotalLabel && (
          <span className="sr-only">
            {t(
              'resourceManager.trackedMemoryOfCapacity',
              '{{tracked}} tracked out of {{capacity}} physical RAM',
              { tracked: trackedLabel, capacity: hostTotalLabel }
            )}
          </span>
        )}
      </div>
      {/* Why: label over value in one column per owner, pinned to both edges, so narrow popovers never wrap the legend. */}
      <div
        className="mt-2 grid justify-between gap-x-3"
        style={{ gridTemplateColumns: `repeat(${owners.length}, minmax(0, auto))` }}
      >
        {owners.map((owner, index) => (
          <div
            key={owner}
            className={cn(
              'flex min-w-0 flex-col gap-0.5',
              index > 0 && index < owners.length - 1 && 'items-center',
              index === owners.length - 1 && 'items-end'
            )}
          >
            <span className="flex min-w-0 max-w-full items-center gap-1 text-2xs text-muted-foreground">
              <OwnerSwatch owner={owner} />
              <span className="truncate" title={labels[owner]}>
                {labels[owner]}
              </span>
            </span>
            {owner === 'agents' && agentsUnknown && ownerSplit ? (
              <span className="my-[3px] block h-2.5 w-12 rounded-sm" style={UNKNOWN_MEMORY_STYLE}>
                <span className="sr-only">{t('resourceManager.unknownValue', 'Unknown')}</span>
              </span>
            ) : (
              <span className="whitespace-nowrap text-foreground">
                {ownerSplit ? formatMemoryCompact(split[owner]?.memory ?? 0) : '—'}
              </span>
            )}
          </div>
        ))}
      </div>
      <div
        className="mt-2 flex h-1 overflow-hidden rounded-sm bg-foreground/[0.08]"
        style={ownerSplit ? undefined : { ...UNKNOWN_MEMORY_STYLE, backgroundColor: 'transparent' }}
        aria-hidden
      >
        {owners.map((owner) => (
          <span
            key={owner}
            className={cn('h-full', OWNER_SWATCH_CLS[owner])}
            style={{ width: `${widths[owner]}%` }}
          />
        ))}
      </div>
      {systemPtys && renderSystemPtys(systemPtys, t)}
      {commitBadgeLabel !== null && commitToneClass && (
        <div className="mt-1.5 text-2xs text-muted-foreground">
          <span className={cn('min-w-0 wrap-anywhere', commitToneClass)}>
            {privateLabel} <span className="whitespace-nowrap">{commitBadgeLabel}</span>
          </span>
        </div>
      )}
    </div>
  )
}
