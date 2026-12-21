import { Layers, RefreshCw, Rows3, Search } from 'lucide-react'
import type { RefObject } from 'react'
import type { TaskStatusChip, TaskViewTab } from './types'
import { statusDotClass } from './TaskPreviewPane'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/class-names'

const VIEW_TABS: { id: TaskViewTab; label: string }[] = [
  { id: 'mine', label: 'Mine' },
  { id: 'sprint', label: 'Sprint' },
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' }
]

export function TaskSplitListToolbar({
  title,
  activeTab,
  onTabChange,
  tabCounts,
  statusChips,
  effectiveStatus,
  onStatusChange,
  query,
  onQueryChange,
  searchRef,
  grouped,
  onToggleGrouped,
  compact,
  onToggleCompact,
  loading,
  onReload
}: {
  title: string
  activeTab: TaskViewTab
  onTabChange: (tab: TaskViewTab) => void
  tabCounts: Record<TaskViewTab, number>
  statusChips: readonly TaskStatusChip[]
  effectiveStatus: string
  onStatusChange: (status: string) => void
  query: string
  onQueryChange: (query: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  grouped: boolean
  onToggleGrouped: () => void
  compact: boolean
  onToggleCompact: () => void
  loading: boolean
  onReload: () => void
}): React.JSX.Element {
  return (
    <>
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/35 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1" role="tablist" aria-label="Task views">
          <span className="mr-2 hidden truncate text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground sm:inline">
            {title}
          </span>
          {VIEW_TABS.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                <span>{tab.label}</span>
                <span className="text-2xs tabular-nums opacity-75">{tabCounts[tab.id]}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              maxLength={200}
              placeholder="Search titles (/)"
              aria-label="Search titles"
              density="compact"
              inset="leadingIcon"
              className="w-48"
            />
          </div>
          <Button
            variant={grouped ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={onToggleGrouped}
            aria-pressed={grouped}
            title="Group by status"
          >
            <Layers className="size-3.5" />
            <span className="hidden md:inline">Group</span>
          </Button>
          <Button
            variant={compact ? 'secondary' : 'ghost'}
            size="icon-sm"
            onClick={onToggleCompact}
            aria-pressed={compact}
            aria-label="Toggle compact rows"
            title="Compact rows"
          >
            <Rows3 className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onReload}
            disabled={loading}
            aria-label="Refresh"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {statusChips.length > 1 ? (
        <div
          className="flex flex-none flex-wrap items-center gap-1.5 border-b border-border/50 bg-muted/15 px-3 py-1.5"
          role="group"
          aria-label="Filter by status"
        >
          {statusChips.map((chip) => {
            const active = effectiveStatus === chip.key
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={active}
                onClick={() => onStatusChange(chip.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-medium transition-colors',
                  active
                    ? 'border-foreground/40 bg-accent text-foreground'
                    : 'border-border/50 bg-background/60 text-muted-foreground hover:border-border hover:text-foreground'
                )}
              >
                {chip.category !== 'all' ? (
                  <span className={cn('size-1.5 rounded-full', statusDotClass(chip.category))} />
                ) : null}
                <span>{chip.label}</span>
                <span className="tabular-nums opacity-75">{chip.count}</span>
              </button>
            )
          })}
        </div>
      ) : null}
    </>
  )
}
