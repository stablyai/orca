import React, { useMemo } from 'react'
import { Bot as BotIcon, Check, ChevronDown, Monitor, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BotAvatar } from '../../bots/BotAvatar'
import type {
  BotTasksFilterState,
  BotTasksStatusCounts,
  BotTasksStatusFilter
} from './bot-tasks-filtering'
import type { BotTasksMachine } from './use-all-bot-tasks'

export function BotTasksFilterBar({
  filter,
  onFilterChange,
  counts,
  machines,
  bots,
  hostLabels,
  searchRef
}: {
  filter: BotTasksFilterState
  onFilterChange: (next: BotTasksFilterState) => void
  counts: BotTasksStatusCounts
  machines: readonly BotTasksMachine[]
  bots: readonly Bot[]
  hostLabels: ReadonlyMap<ExecutionHostId, string>
  searchRef: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const localLabel = t('bots.items.thisComputer', 'This Mac')

  const tabs: readonly {
    id: BotTasksStatusFilter
    label: string
    count: number
    accent?: boolean
  }[] = [
    { id: 'open', label: t('botTasks.tabs.open', 'All open'), count: counts.open },
    {
      id: 'needs_you',
      label: t('bots.items.status.needsYou', 'Needs you'),
      count: counts.needs_you,
      accent: counts.needs_you > 0
    },
    { id: 'working', label: t('bots.items.status.working', 'In progress'), count: counts.working },
    { id: 'waiting', label: t('bots.items.status.waiting', 'Waiting'), count: counts.waiting },
    { id: 'planned', label: t('bots.items.status.planned', 'Planned'), count: counts.planned },
    { id: 'closed', label: t('botTasks.tabs.closed', 'Closed'), count: counts.closed }
  ]

  const groupedBots = useMemo(() => {
    const byHost = new Map<ExecutionHostId, { label: string; bots: Bot[] }>()
    for (const bot of bots) {
      const existing = byHost.get(bot.hostId)
      if (existing) {
        existing.bots.push(bot)
      } else {
        byHost.set(bot.hostId, {
          label:
            bot.hostId === LOCAL_EXECUTION_HOST_ID
              ? (hostLabels.get(bot.hostId) ?? localLabel)
              : (hostLabels.get(bot.hostId) ?? bot.hostId),
          bots: [bot]
        })
      }
    }
    return [...byHost.entries()]
  }, [bots, hostLabels, localLabel])

  const selectedMachine = machines.find((m) => m.hostId === filter.hostId) ?? null
  const machineRows = useBoundedHostRows(
    machines.map((machine) => ({ ...machine, id: machine.hostId })),
    filter.hostId ? new Set([filter.hostId]) : undefined
  )
  const selectedBotCount = filter.botKeys?.length ?? 0

  const toggleBotKey = (key: string): void => {
    const current = filter.botKeys ?? []
    const next = current.includes(key) ? current.filter((k) => k !== key) : [...current, key]
    onFilterChange({ ...filter, botKeys: next.length > 0 ? next : null })
  }

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 px-4 py-2.5">
      <div
        className="flex flex-wrap items-center gap-1"
        role="tablist"
        aria-label={t('botTasks.tabs.aria', 'Task status filter')}
      >
        {tabs.map((tab) => {
          const active = filter.status === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onFilterChange({ ...filter, status: tab.id })}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition',
                active
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              <span>{tab.label}</span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] tabular-nums',
                  tab.accent
                    ? 'bg-status-warning-background font-semibold text-status-warning-foreground'
                    : active
                      ? 'bg-background/80 text-foreground'
                      : 'bg-muted text-muted-foreground'
                )}
              >
                {tab.count}
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={searchRef}
            value={filter.query}
            onChange={(e) => onFilterChange({ ...filter, query: e.target.value })}
            placeholder={t('botTasks.searchPlaceholder', 'Search tasks, #number, bot, or machine…')}
            density="compact"
            inset="leadingIcon"
            adornment="clearButton"
            aria-label={t('botTasks.searchAria', 'Search bot tasks')}
          />
          {filter.query ? (
            <button
              type="button"
              onClick={() => onFilterChange({ ...filter, query: '' })}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label={t('common.clear', 'Clear search')}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>

        {machines.length > 1 || filter.hostId !== null ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="xs" className="h-7">
                <Monitor className="size-3 text-muted-foreground" aria-hidden />
                <span className="max-w-[120px] truncate">
                  {selectedMachine
                    ? selectedMachine.label
                    : t('botTasks.filter.allMachines', 'All machines')}
                </span>
                <ChevronDown className="size-3 text-muted-foreground" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              <DropdownMenuItem onSelect={() => onFilterChange({ ...filter, hostId: null })}>
                <span className="flex-1">{t('botTasks.filter.allMachines', 'All machines')}</span>
                {filter.hostId === null ? <Check className="size-3" /> : null}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {machineRows.searchable ? (
                <HostListSearchField
                  value={machineRows.query}
                  onChange={machineRows.setQuery}
                  inMenu
                />
              ) : null}
              <div className="scrollbar-sleek max-h-80 overflow-y-auto">
                {machineRows.shown.map((machine) => (
                  <DropdownMenuItem
                    key={machine.hostId}
                    onSelect={() => onFilterChange({ ...filter, hostId: machine.hostId })}
                  >
                    <span className="min-w-0 flex-1 truncate">{machine.label}</span>
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {machine.botCount}
                    </span>
                    {filter.hostId === machine.hostId ? <Check className="size-3" /> : null}
                  </DropdownMenuItem>
                ))}
              </div>
              <HostListOverflowNote hiddenCount={machineRows.hiddenCount} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {bots.length > 1 || selectedBotCount > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="xs" className="h-7">
                <BotIcon className="size-3 text-muted-foreground" aria-hidden />
                <span>
                  {selectedBotCount > 0
                    ? t('botTasks.filter.botsSelected', '{{count}} bots', {
                        count: selectedBotCount
                      })
                    : t('botTasks.filter.allBots', 'All bots')}
                </span>
                <ChevronDown className="size-3 text-muted-foreground" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[220px]">
              <DropdownMenuItem onSelect={() => onFilterChange({ ...filter, botKeys: null })}>
                <span className="flex-1">{t('botTasks.filter.allBots', 'All bots')}</span>
                {selectedBotCount === 0 ? <Check className="size-3" /> : null}
              </DropdownMenuItem>
              <div className="scrollbar-sleek max-h-80 overflow-y-auto">
                {groupedBots.map(([hostId, group]) => (
                  <React.Fragment key={hostId}>
                    <DropdownMenuSeparator />
                    {groupedBots.length > 1 ? (
                      <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
                    ) : null}
                    {group.bots.map((bot) => {
                      const key = botRefKey(bot)
                      const checked = filter.botKeys?.includes(key) ?? false
                      return (
                        <DropdownMenuCheckboxItem
                          key={key}
                          checked={checked}
                          onSelect={(event) => {
                            event.preventDefault()
                            toggleBotKey(key)
                          }}
                        >
                          <BotAvatar bot={bot} className="size-4 shrink-0 rounded text-3xs" />
                          <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                        </DropdownMenuCheckboxItem>
                      )
                    })}
                  </React.Fragment>
                ))}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  )
}
