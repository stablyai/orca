import { ChevronDown, Filter, Search, X } from 'lucide-react'
import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getWorkspaceStatusVisualMeta } from '../../sidebar/workspace-status/presentation/workspace-status'
import type {
  DashboardCard,
  DashboardCardBot,
  DashboardFilterOptions
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import {
  activeDashboardFilterCount,
  EMPTY_DASHBOARD_FILTERS,
  type DashboardFilters,
  type DashboardReviewFilter,
  toggleDashboardFilter
} from './agent-board-filtering'
import {
  projectOptions,
  REVIEW_OPTIONS,
  reviewCountsByState,
  reviewStateLabel,
  workspaceStatusOptions
} from './agent-dashboard-filter-options'
import { AgentDashboardFilterChips } from './AgentDashboardFilterChips'
import { FilterOptionCount } from './FilterOptionCount'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

function dashboardBotLabel(bot: DashboardCardBot, duplicateNames: ReadonlySet<string>): string {
  return duplicateNames.has(bot.name) ? `${bot.name} · ${bot.hostLabel}` : bot.name
}

type AgentDashboardToolbarProps = {
  cards: DashboardCard[]
  filterOptions?: DashboardFilterOptions
  filteredCount: number
  query: string
  onQueryChange: (query: string) => void
  filters: DashboardFilters
  onFiltersChange: (filters: DashboardFilters) => void
  searchInputRef: React.RefObject<HTMLInputElement | null>
  /** Use a popover for range sliders; Radix menus consume their arrow keys. */
  filterControl?: React.ReactNode
}

export function AgentDashboardToolbar({
  cards,
  filterOptions,
  filteredCount,
  query,
  onQueryChange,
  filters,
  onFiltersChange,
  searchInputRef,
  filterControl
}: AgentDashboardToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const isMac = navigator.userAgent.includes('Mac')
  const projects = useMemo(
    () => projectOptions(cards, filterOptions?.projects),
    [cards, filterOptions?.projects]
  )
  const statuses = useMemo(
    () => workspaceStatusOptions(cards, filterOptions?.workspaceStatuses, t),
    [cards, filterOptions?.workspaceStatuses, t]
  )
  const reviewCounts = useMemo(() => reviewCountsByState(cards), [cards])
  const { bots, duplicateNames } = useMemo(() => {
    const options = new Map<string, DashboardCardBot>()
    for (const { bot } of cards) {
      if (bot) {
        options.set(bot.key, bot)
      }
    }
    for (const bot of filterOptions?.bots ?? []) {
      options.set(bot.key, bot)
    }
    const names = new Set<string>()
    const duplicates = new Set<string>()
    for (const { name } of options.values()) {
      if (names.has(name)) {
        duplicates.add(name)
      }
      names.add(name)
    }
    return { bots: options, duplicateNames: duplicates }
  }, [cards, filterOptions?.bots])
  const allBotsLabel = t('dashboardPopout.filters.allBots', 'All bots')
  const selectedBot = filters.bot
  const botLabel =
    typeof selectedBot === 'object'
      ? dashboardBotLabel(bots.get(selectedBot.key) ?? selectedBot, duplicateNames)
      : selectedBot === 'bots'
        ? allBotsLabel
        : undefined
  const selectBot = (value: string): void => {
    const bot = value === 'all' || value === 'bots' ? value : bots.get(value)
    if (bot) {
      onFiltersChange({ ...filters, bot })
    }
  }
  const activeCount = activeDashboardFilterCount(filters)
  const toggleProject = (id: string): void =>
    onFiltersChange({ ...filters, projects: toggleDashboardFilter(filters.projects, id) })
  const toggleStatus = (id: string): void =>
    onFiltersChange({
      ...filters,
      workspaceStatuses: toggleDashboardFilter(filters.workspaceStatuses, id)
    })
  const toggleReview = (id: DashboardReviewFilter): void =>
    onFiltersChange({
      ...filters,
      reviewStates: toggleDashboardFilter(filters.reviewStates, id)
    })
  const clearFilters = (): void => onFiltersChange(EMPTY_DASHBOARD_FILTERS)
  const reviewLabel = (id: DashboardReviewFilter): string =>
    t('dashboardPopout.filters.reviewChip', 'Review: {{state}}', {
      state: reviewStateLabel(id)
    })

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t(
              'dashboardPopout.search.placeholder',
              'Search worktree, project, or agent…'
            )}
            aria-label={t('dashboardPopout.search.label', 'Search agents')}
            className="h-7 bg-muted/55 pr-16 pl-7 text-xs"
          />
          {query ? (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onQueryChange('')}
              aria-label={t('dashboardPopout.search.clear', 'Clear search')}
              className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground"
            >
              <X className="size-3" />
            </Button>
          ) : (
            <ShortcutKeyCombo
              keys={[isMac ? '⌘' : 'Ctrl', 'K']}
              className="pointer-events-none absolute top-1/2 right-1 -translate-y-1/2"
              keyCapClassName="min-w-4 px-1 py-0 text-[9px] shadow-none"
              separatorClassName="text-[9px] text-muted-foreground"
            />
          )}
        </div>
        {!filterControl && (query || activeCount > 0) ? (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {t('dashboardPopout.search.results', '{{shown}} of {{total}} shown', {
              shown: filteredCount,
              total: cards.length
            })}
          </span>
        ) : null}
        {filterControl ?? (
          <DropdownMenu>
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
              <DropdownMenuLabel>
                {t('dashboardPopout.filters.botActivity', 'Bot activity')}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={typeof selectedBot === 'string' ? selectedBot : selectedBot.key}
                onValueChange={selectBot}
              >
                <DropdownMenuRadioItem value="all">
                  {t('dashboardPopout.filters.allActivity', 'All activity')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="bots">{allBotsLabel}</DropdownMenuRadioItem>
                {[...bots.values()].map((bot) => (
                  <DropdownMenuRadioItem key={bot.key} value={bot.key}>
                    <span className="min-w-0 wrap-anywhere whitespace-normal">
                      {dashboardBotLabel(bot, duplicateNames)}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t('dashboardPopout.filters.project', 'Project')}
              </DropdownMenuLabel>
              {projects.map((option) => (
                <DropdownMenuCheckboxItem
                  key={option.id}
                  checked={filters.projects.includes(option.id)}
                  onCheckedChange={() => toggleProject(option.id)}
                  onSelect={(event) => event.preventDefault()}
                >
                  <span className="truncate">{option.label}</span>
                  <FilterOptionCount count={option.count} />
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t('dashboardPopout.filters.workspaceStatus', 'Workspace status')}
              </DropdownMenuLabel>
              {statuses.map((option) => {
                const meta = getWorkspaceStatusVisualMeta(
                  {
                    id: option.id,
                    label: option.label,
                    color: option.color
                  },
                  t
                )
                return (
                  <DropdownMenuCheckboxItem
                    key={option.id}
                    checked={filters.workspaceStatuses.includes(option.id)}
                    onCheckedChange={() => toggleStatus(option.id)}
                    onSelect={(event) => event.preventDefault()}
                  >
                    <span className={cn('size-2 rounded-full', meta.swatch)} />
                    <span className="truncate">{option.label}</span>
                    <FilterOptionCount count={option.count} />
                  </DropdownMenuCheckboxItem>
                )
              })}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t('dashboardPopout.filters.reviewStatus', 'PR / MR status')}
              </DropdownMenuLabel>
              {REVIEW_OPTIONS.map((option) => (
                <DropdownMenuCheckboxItem
                  key={option}
                  checked={filters.reviewStates.includes(option)}
                  onCheckedChange={() => toggleReview(option)}
                  onSelect={(event) => event.preventDefault()}
                >
                  <span>{reviewStateLabel(option, t)}</span>
                  <FilterOptionCount count={reviewCounts.get(option) ?? 0} />
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={activeCount === 0}
                onSelect={clearFilters}
                className="text-muted-foreground"
              >
                <X className="size-3.5" />
                {t('dashboardPopout.filters.clearAll', 'Clear all filters')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {!filterControl && activeCount > 0 ? (
        <AgentDashboardFilterChips
          filters={filters}
          projects={projects}
          statuses={statuses}
          reviewLabel={reviewLabel}
          onProjectToggle={toggleProject}
          onStatusToggle={toggleStatus}
          onReviewToggle={toggleReview}
          botLabel={botLabel}
          onClearBot={() => selectBot('all')}
          onClear={clearFilters}
        />
      ) : null}
    </>
  )
}
