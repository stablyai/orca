import { Search, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** Compact inline filter bar above the unified thread list. */
export function ThreadListFilterBar({
  query,
  onQueryChange,
  unreadOnly,
  onToggleUnread,
  unreadCount
}: {
  query: string
  onQueryChange: (value: string) => void
  unreadOnly: boolean
  onToggleUnread: () => void
  unreadCount: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center gap-1.5 px-2.5 pt-1 pb-1.5">
      <div className="relative flex min-w-0 flex-1 items-center">
        <Search
          aria-hidden
          className="pointer-events-none absolute left-2 size-3 text-muted-foreground/75"
        />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              event.stopPropagation()
              onQueryChange('')
            }
          }}
          placeholder={t('threads.filterPlaceholder', 'Filter threads…')}
          aria-label={t('threads.filterPlaceholder', 'Filter threads…')}
          className="h-6.5 w-full min-w-0 rounded-md border border-border/60 bg-background/50 pr-6 pl-6.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
        />
        {query ? (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            aria-label={t('threads.clearFilters', 'Clear filters')}
            className="absolute right-1 flex size-4.5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>
      <button
        type="button"
        aria-pressed={unreadOnly}
        onClick={onToggleUnread}
        className={cn(
          'flex h-6.5 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
          unreadOnly
            ? 'border-worktree-sidebar-ring/60 bg-accent text-accent-foreground'
            : 'border-border/60 bg-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground'
        )}
      >
        <span>{t('threads.unreadFilter', 'Unread')}</span>
        {unreadCount > 0 ? <span className="tabular-nums opacity-80">{unreadCount}</span> : null}
      </button>
    </div>
  )
}

export function ThreadListNoMatchesLine({ onClear }: { onClear: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-start gap-1.5 py-2 pr-4 pl-3 text-[11px] text-muted-foreground">
      <span>{t('threads.noMatches', 'No matching threads.')}</span>
      <button
        type="button"
        onClick={onClear}
        className="text-foreground underline-offset-2 hover:underline"
      >
        {t('threads.clearFilters', 'Clear filters')}
      </button>
    </div>
  )
}
