import { useEffect, useMemo, useRef, useState } from 'react'
import { XIcon } from 'lucide-react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DashboardColumnFrame } from '@/components/dashboard/board/DashboardColumnFrame'
import {
  DashboardSearchField,
  useDashboardSearchShortcut
} from '@/components/dashboard/board/DashboardSearchField'
import type { BotBoardCard, BotBoardSnapshot } from '#shared/bots/bot-board-snapshot'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  BOT_DASHBOARD_LANES,
  matchesBotDashboardQuery,
  type BotDashboardLane
} from '#shared/bots/bot-dashboard-lanes'
import { BotDashboardCard } from './BotDashboardCard'
import {
  BotDashboardFilterChips,
  BotDashboardFilterMenu,
  botDashboardFilterCount,
  NO_BOT_DASHBOARD_FILTERS,
  type BotDashboardFilterOption,
  type BotDashboardFilters
} from './BotDashboardFilterControls'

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
  const [filters, setFilters] = useState<BotDashboardFilters>(NO_BOT_DASHBOARD_FILTERS)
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
  const hostOptions: BotDashboardFilterOption[] = [...hostLabelById.keys()].map((id) => ({
    id,
    label: hostLabel(id),
    count: allCards.filter((card) => card.hostId === id).length
  }))
  const groupOptions: BotDashboardFilterOption[] = [...groupNames].map(([id, label]) => ({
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

  const activeCount = botDashboardFilterCount(filters)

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
          <BotDashboardFilterMenu
            hostOptions={hostOptions}
            groupOptions={groupOptions}
            filters={filters}
            onFiltersChange={setFilters}
            onOpenChange={onMenuOpenChange}
          />
        </div>
        <BotDashboardFilterChips
          filters={filters}
          onFiltersChange={setFilters}
          hostLabel={hostLabel}
          groupLabel={(id) => groupNames.get(id) ?? id}
        />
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

function rank(card: BotBoardCard): number {
  return card.unread ? 0 : card.paused ? 2 : 1
}
