import { ChevronDown, ListFilter, X } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { FilterOptionCount } from '@/components/dashboard/board/FilterOptionCount'
import { toggleDashboardFilter } from '@/components/dashboard/board/agent-board-filtering'

export type BotDashboardFilters = { hosts: string[]; groups: string[] }

export type BotDashboardFilterOption = { id: string; label: string; count: number }

export const NO_BOT_DASHBOARD_FILTERS: BotDashboardFilters = { hosts: [], groups: [] }

export function botDashboardFilterCount(filters: BotDashboardFilters): number {
  return filters.hosts.length + filters.groups.length
}

function withHostToggled(filters: BotDashboardFilters, id: string): BotDashboardFilters {
  return { ...filters, hosts: toggleDashboardFilter(filters.hosts, id) }
}

function withGroupToggled(filters: BotDashboardFilters, id: string): BotDashboardFilters {
  return { ...filters, groups: toggleDashboardFilter(filters.groups, id) }
}

/** The Bots board's Filter button and its Computer and Group choices. */
export function BotDashboardFilterMenu({
  hostOptions,
  groupOptions,
  filters,
  onFiltersChange,
  onOpenChange
}: {
  hostOptions: readonly BotDashboardFilterOption[]
  groupOptions: readonly BotDashboardFilterOption[]
  filters: BotDashboardFilters
  onFiltersChange: (filters: BotDashboardFilters) => void
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeCount = botDashboardFilterCount(filters)

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          className={cn('h-7 gap-1.5 px-2 text-xs', activeCount > 0 && 'border-foreground/25')}
        >
          <ListFilter className="size-3" />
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
          onToggle={(id) => onFiltersChange(withHostToggled(filters, id))}
        />
        {groupOptions.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <BotDashboardFilterFacet
              label={t('botDashboard.filters.group', 'Group')}
              options={groupOptions}
              selected={filters.groups}
              onToggle={(id) => onFiltersChange(withGroupToggled(filters, id))}
            />
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={activeCount === 0}
          onSelect={() => onFiltersChange(NO_BOT_DASHBOARD_FILTERS)}
          className="text-muted-foreground"
        >
          <X className="size-3.5" />
          {t('dashboardPopout.filters.clearAll', 'Clear all filters')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The chosen filters as chips, each with its own remove button. */
export function BotDashboardFilterChips({
  filters,
  onFiltersChange,
  hostLabel,
  groupLabel
}: {
  filters: BotDashboardFilters
  onFiltersChange: (filters: BotDashboardFilters) => void
  hostLabel: (id: string) => string
  groupLabel: (id: string) => string
}): React.JSX.Element | null {
  const t = useTranslate()
  const filterLabels = [
    ...filters.hosts.map((id) => ({
      key: `h:${id}`,
      label: hostLabel(id),
      remove: () => onFiltersChange(withHostToggled(filters, id))
    })),
    ...filters.groups.map((id) => ({
      key: `g:${id}`,
      label: groupLabel(id),
      remove: () => onFiltersChange(withGroupToggled(filters, id))
    }))
  ]
  return filterLabels.length > 0 ? (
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
  ) : null
}

/** One facet of the Filter menu: a label and its checkable options with counts. */
function BotDashboardFilterFacet({
  label,
  options,
  selected,
  onToggle
}: {
  label: string
  options: readonly BotDashboardFilterOption[]
  selected: readonly string[]
  onToggle: (id: string) => void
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
