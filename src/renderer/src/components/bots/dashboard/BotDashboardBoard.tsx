import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Filter, X, XIcon } from 'lucide-react'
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
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DashboardColumnFrame } from '@/components/dashboard/board/DashboardColumnFrame'
import {
  DashboardSearchField,
  useDashboardSearchShortcut
} from '@/components/dashboard/board/DashboardSearchField'
import { FilterOptionCount } from '@/components/dashboard/board/FilterOptionCount'
import { toggleDashboardFilter } from '@/components/dashboard/board/agent-board-filtering'
import type { BotBoardCard, BotBoardSnapshot } from '../../../../../shared/bots/bot-board-snapshot'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  BOT_DASHBOARD_LANES,
  matchesBotDashboardQuery,
  type BotDashboardLane
} from '../../../../../shared/bots/bot-dashboard-lanes'
import { BotDashboardCard } from './BotDashboardCard'

export type BotDashboardFilters = { hosts: string[]; groups: string[] }

const NO_FILTERS: BotDashboardFilters = { hosts: [], groups: [] }

function laneLabel(lane: BotDashboardLane, t: Translate): string {
  switch (lane) {
    case 'needsYou':
      return t('botDashboard.lane.needsYou', 'Needs you')
    case 'working':
      return t('botDashboard.lane.working', 'Working')
    case 'waiting':
      return t('botDashboard.lane.waiting', 'Waiting')
  }
}

type FilterOption<T extends string = string> = { id: T; label: string; count: number }

/** The Bots board: every bot by what it needs from its owner. It draws a snapshot alone, so the
 *  in-window sheet and the pop-out window share it. */
export function BotDashboardBoard({
  snapshot,
  onOpenBot,
  onClose,
  onMenuOpenChange,
  headerActions,
  containerClassName = 'h-full w-full bg-transparent'
}: {
  snapshot: BotBoardSnapshot
  onOpenBot: (card: BotBoardCard) => void
  /** In-window hosts provide a close control; the pop-out uses its native window controls. */
  onClose?: () => void
  onMenuOpenChange?: (open: boolean) => void
  headerActions?: React.ReactNode
  containerClassName?: string
}): React.JSX.Element {
  const allCards = snapshot.cards
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<BotDashboardFilters>(NO_FILTERS)
  const searchInputRef = useRef<HTMLInputElement>(null)
  useDashboardSearchShortcut(searchInputRef)
  const [now, setNow] = useState(() => Date.now())
  useEffect(
    () => installWindowVisibilityInterval({ run: () => setNow(Date.now()), intervalMs: 30_000 }),
    []
  )

  const thisComputer = t('botDashboard.filters.thisComputer', 'This computer')
  const hostLabelById = useMemo(
    () => new Map(allCards.map((card) => [card.hostId, card.hostLabel ?? ''])),
    [allCards]
  )
  const hostLabel = (hostId: string): string => hostLabelById.get(hostId) || thisComputer
  const groupNames = useMemo(
    () => new Map(snapshot.groups.map((group) => [group.key, group.name])),
    [snapshot.groups]
  )
  const hostOptions: FilterOption[] = [...hostLabelById.keys()].map((id) => ({
    id,
    label: hostLabel(id),
    count: allCards.filter((card) => card.hostId === id).length
  }))
  const groupOptions: FilterOption[] = [...groupNames].map(([id, label]) => ({
    id,
    label,
    count: allCards.filter((card) => card.groupKeys.includes(id)).length
  }))
  const shown = allCards.filter(
    (card) =>
      (filters.hosts.length === 0 || filters.hosts.includes(card.hostId)) &&
      (filters.groups.length === 0 || card.groupKeys.some((key) => filters.groups.includes(key))) &&
      matchesBotDashboardQuery(query, [
        card.name,
        hostLabel(card.hostId),
        card.purpose ?? '',
        ...card.groupKeys.map((key) => groupNames.get(key) ?? '')
      ])
  )
  const lanes = new Map<BotDashboardLane, BotBoardCard[]>(
    BOT_DASHBOARD_LANES.map((lane) => [lane, shown.filter((card) => card.lane === lane)])
  )
  // Unread replies lead the quiet bots; paused ones trail.
  lanes.get('waiting')!.sort((a, b) => rank(a) - rank(b))

  const activeCount = filters.hosts.length + filters.groups.length
  const filterLabels = [
    ...filters.hosts.map((id) => ({
      key: `h:${id}`,
      label: hostLabel(id),
      remove: () => toggleHost(id)
    })),
    ...filters.groups.map((id) => ({
      key: `g:${id}`,
      label: groupNames.get(id) ?? id,
      remove: () => toggleGroup(id)
    }))
  ]
  const toggleHost = (id: string): void =>
    setFilters({ ...filters, hosts: toggleDashboardFilter(filters.hosts, id) })
  const toggleGroup = (id: string): void =>
    setFilters({ ...filters, groups: toggleDashboardFilter(filters.groups, id) })

  return (
    <TooltipProvider>
      <div
        className={cn('relative flex flex-col bg-background text-foreground', containerClassName)}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <h1 className="text-[13px] font-semibold">{t('botDashboard.title', 'Bots')}</h1>
          <span className="text-[11px] text-muted-foreground">
            {t('dashboardPopout.total', '{{count}} total', { count: allCards.length })}
          </span>
          {headerActions || onClose ? (
            <div className="ml-auto flex items-center gap-1">
              {headerActions}
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t('botDashboard.close', 'Close Bots board')}
                  className="rounded-sm p-1 text-muted-foreground opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <XIcon className="size-4" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <DashboardSearchField
            query={query}
            onQueryChange={setQuery}
            inputRef={searchInputRef}
            placeholder={t('botDashboard.search.placeholder', 'Search bot, computer, or group…')}
            label={t('botDashboard.search.label', 'Search bots')}
          />
          {query || activeCount > 0 ? (
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {t('dashboardPopout.search.results', '{{shown}} of {{total}} shown', {
                shown: shown.length,
                total: allCards.length
              })}
            </span>
          ) : null}
          <DropdownMenu onOpenChange={onMenuOpenChange}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="xs"
                className={cn(
                  'h-7 gap-1.5 px-2 text-xs',
                  activeCount > 0 && 'border-foreground/25'
                )}
              >
                <Filter className="size-3" />
                {t('dashboardPopout.filters.label', 'Filter')}
                {activeCount > 0 ? (
                  <span className="rounded-full bg-foreground px-1.5 py-px text-[10px] leading-none text-background">
                    {activeCount}
                  </span>
                ) : null}
                <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64" sideOffset={6}>
              <BotDashboardFilterFacet
                label={t('botDashboard.filters.computer', 'Computer')}
                options={hostOptions}
                selected={filters.hosts}
                onToggle={toggleHost}
              />
              {groupOptions.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <BotDashboardFilterFacet
                    label={t('botDashboard.filters.group', 'Group')}
                    options={groupOptions}
                    selected={filters.groups}
                    onToggle={toggleGroup}
                  />
                </>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={activeCount === 0}
                onSelect={() => setFilters(NO_FILTERS)}
                className="text-muted-foreground"
              >
                <X className="size-3.5" />
                {t('dashboardPopout.filters.clearAll', 'Clear all filters')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {filterLabels.length > 0 ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
            {filterLabels.map((chip) => (
              <span
                key={chip.key}
                className="inline-flex h-[22px] items-center gap-1 rounded-full border border-border bg-muted/55 pr-1 pl-2 text-[11px]"
              >
                {chip.label}
                <button
                  type="button"
                  onClick={chip.remove}
                  aria-label={t('dashboardPopout.filters.remove', 'Remove {{label}} filter', {
                    label: chip.label
                  })}
                  className="rounded-full text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="scrollbar-sleek flex min-h-0 flex-1 overflow-x-auto p-3">
          <div className="mx-auto flex w-full max-w-[1280px] gap-3">
            {BOT_DASHBOARD_LANES.map((lane) => {
              const laneCards = lanes.get(lane)!
              return (
                <DashboardColumnFrame
                  key={lane}
                  label={laneLabel(lane, t)}
                  count={laneCards.length}
                >
                  <div role="list" className="flex flex-col gap-2">
                    {laneCards.map((card) => (
                      <div key={card.key} role="listitem">
                        <BotDashboardCard card={card} now={now} onOpen={onOpenBot} />
                      </div>
                    ))}
                  </div>
                </DashboardColumnFrame>
              )
            })}
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
}

/** One facet of the Filter menu: a label and its checkable options with counts. */
function BotDashboardFilterFacet<T extends string>({
  label,
  options,
  selected,
  onToggle
}: {
  label: string
  options: readonly FilterOption<T>[]
  selected: readonly T[]
  onToggle: (id: T) => void
}): React.JSX.Element {
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {options.map((option) => (
        <DropdownMenuCheckboxItem
          key={option.id}
          checked={selected.includes(option.id)}
          onCheckedChange={() => onToggle(option.id)}
          onSelect={(event) => event.preventDefault()}
        >
          <span className="truncate">{option.label}</span>
          <FilterOptionCount count={option.count} />
        </DropdownMenuCheckboxItem>
      ))}
    </>
  )
}

function rank(card: BotBoardCard): number {
  return card.unread ? 0 : card.paused ? 2 : 1
}
