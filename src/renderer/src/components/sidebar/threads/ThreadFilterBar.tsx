import { useCallback, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { SavedThread, SidebarThread } from './thread-record'
import { threadState } from './thread-tree'
import { useThreadSearch } from './use-thread-search'

const FILTERS = ['all', 'unread', 'running', 'attention', 'failed'] as const
type ThreadFilter = (typeof FILTERS)[number]

export function useThreadFilter(
  threads: readonly SidebarThread[],
  records: Pick<ReadonlyMap<string, SavedThread>, 'get'>
) {
  const search = useThreadSearch(threads, records)
  const [filter, choose] = useState<ThreadFilter>('all')
  const [opened, setOpened] = useState<string>()
  const setFilter = useCallback((next: ThreadFilter) => {
    choose(next)
    setOpened(undefined)
  }, [])
  const { found } = search
  const matches = useMemo(() => {
    if (filter === 'all') {
      return found
    }
    return (thread: SidebarThread) =>
      (filter === 'unread'
        ? thread.unread || thread.paneKey === opened
        : threadState(thread) === filter) &&
      (!found || found(thread))
  }, [filter, opened, found])
  return {
    ...search,
    filter,
    setFilter,
    matches,
    /** Opening a thread reads it, so it stays under Unread until another is opened. */
    keepOpened: setOpened
  }
}

export function ThreadFilterBar({
  filter,
  setFilter,
  query,
  setQuery,
  found,
  pending,
  unreadable
}: Omit<ReturnType<typeof useThreadFilter>, 'matches' | 'keepOpened'>) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const label = t('threads.searchThreads', 'Search threads')
  const names: Record<ThreadFilter, string> = {
    all: t('threads.filterAll', 'All'),
    unread: t('threads.filterUnread', 'Unread'),
    running: t('threads.filterRunning', 'Running'),
    attention: t('threads.filterAttention', 'Attention'),
    failed: t('threads.filterFailed', 'Failures')
  }
  return (
    <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={input}
          type="text"
          value={query}
          maxLength={500}
          aria-label={label}
          placeholder={label}
          density="compact"
          inset="leadingIcon"
          adornment={query ? 'trailing' : 'none'}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query && !isImeOwnedKeyboardEvent(event)) {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
            }
          }}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('settings.search.clear', 'Clear search')}
            className="absolute top-1/2 right-1 -translate-y-1/2"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery('')
              input.current?.focus()
            }}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        density="compact"
        size="xs"
        value={filter}
        aria-label={t('threads.filter', 'Filter threads')}
        onValueChange={(value) => {
          const next = FILTERS.find((name) => name === value)
          if (next) {
            setFilter(next)
          }
        }}
        // Long labels take a second line in a narrow sidebar rather than lose their ends.
        className="w-full flex-wrap"
      >
        {FILTERS.map((name) => (
          <ToggleGroupItem key={name} value={name} className="min-w-fit flex-auto">
            {names[name]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {found && (pending || unreadable > 0) && (
        <p role="status" className="px-0.5 text-2xs text-muted-foreground">
          {pending
            ? t('threads.searching', 'Searching…')
            : t(
                'threads.searchUnreadable',
                'The content of {{count}} conversations could not be read.',
                {
                  count: unreadable,
                  defaultValue_one: 'The content of {{count}} conversation could not be read.'
                }
              )}
        </p>
      )}
    </div>
  )
}
