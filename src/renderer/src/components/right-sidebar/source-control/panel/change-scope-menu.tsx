import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GitGraph, Search } from 'lucide-react'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { SWITCHER_SEARCH } from '@/components/ui/switcher-search'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type { GitHistoryPanelState } from '../sync/use-git-history'
import {
  ALL_CHANGES_SCOPE,
  changeScopeKey,
  commitScopeFromPage,
  filterHistoryCommits,
  type SourceControlChangeScope
} from './change-scope'

const MENU_ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitem"]'
const MENU_NOTE_CLASS = 'px-2.5 py-1 text-xs text-muted-foreground'
/** The commit list shows this many 24px rows (max-h-60), then scrolls. */
const COMMIT_LIST_ROWS = 10

const MINUTE_S = 60
const HOUR_S = 60 * MINUTE_S
const DAY_S = 24 * HOUR_S
const YEAR_S = 365 * DAY_S

/** The checks list's age steps ("10m ago") without "ago", rolled up to years so nothing reads "400d". */
function commitAge(item: GitHistoryItem, intlLocale: string): string {
  if (item.timestamp == null || !Number.isFinite(item.timestamp)) {
    return ''
  }
  const seconds = Math.max(0, Math.floor((Date.now() - item.timestamp) / 1000))
  const [value, unit] =
    seconds < MINUTE_S
      ? [seconds, 'second' as const]
      : seconds < HOUR_S
        ? [seconds / MINUTE_S, 'minute' as const]
        : seconds < DAY_S
          ? [seconds / HOUR_S, 'hour' as const]
          : seconds < YEAR_S
            ? [seconds / DAY_S, 'day' as const]
            : [seconds / YEAR_S, 'year' as const]
  return formatUiNarrowDuration(Math.floor(value), unit, intlLocale)
}

function CommitRow({
  value,
  label,
  age,
  searchDefault
}: {
  value: string
  label: string
  age: string
  searchDefault?: boolean
}): React.JSX.Element {
  return (
    <DropdownMenuRadioItem
      value={value}
      indicator="trailing-check"
      data-search-default={searchDefault || undefined}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {age ? (
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{age}</span>
      ) : null}
    </DropdownMenuRadioItem>
  )
}

// The checks list skeleton's static shade and row widths (CheckRowsLoading), so list skeletons read as one.
const SKELETON_BAR_CLASS = 'shrink-0 rounded bg-muted-foreground/15'
const SKELETON_ROW_WIDTHS = ['w-2/5', 'w-1/3', 'w-1/2', 'w-1/4', 'w-3/8']

/** Placeholder commit rows: a CommitRow's height, inset, subject and age columns, and check gutter. */
function CommitRowsLoading(): React.JSX.Element {
  return (
    <>
      {SKELETON_ROW_WIDTHS.map((width) => (
        <div key={width} aria-hidden="true" className="flex h-6 items-center gap-2 px-2.5">
          <span className={cn(SKELETON_BAR_CLASS, 'h-2.5', width)} />
          <span className={cn(SKELETON_BAR_CLASS, 'ms-auto h-2 w-5')} />
          <span className="size-3.5 shrink-0" />
        </div>
      ))}
    </>
  )
}

function moveThroughCommitFilter(
  event: React.KeyboardEvent<HTMLDivElement>,
  input: HTMLInputElement | null
): void {
  if (!input || isImeOwnedKeyboardEvent(event) || !(event.target instanceof HTMLElement)) {
    return
  }
  const down = event.key === 'ArrowDown'
  if (!down && event.key !== 'ArrowUp') {
    return
  }
  let above: HTMLElement | undefined
  let below: HTMLElement | undefined
  for (const item of event.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)) {
    if (item.hasAttribute('data-disabled')) {
      continue
    }
    if (item.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING) {
      above = item
    } else {
      below = item
      break
    }
  }
  const row = event.target.closest(MENU_ITEM_SELECTOR)
  const destination =
    event.target === input
      ? down
        ? below
        : above
      : (down && row === above) || (!down && row === below)
        ? input
        : null
  if (destination) {
    event.preventDefault()
    event.stopPropagation()
    destination.focus()
  }
}

export function SourceControlChangeScopeMenuContent({
  scope,
  onScopeChange,
  rowWidth,
  historyContextKey,
  historyState,
  graphSupported,
  onOpenGitGraph,
  onRetry
}: {
  scope: SourceControlChangeScope
  onScopeChange: (scope: SourceControlChangeScope) => void
  /** The file-list header's width; the menu spans it less 4px a side, up to 320px. */
  rowWidth: number | null
  historyContextKey: string
  historyState: GitHistoryPanelState
  graphSupported: boolean
  onOpenGitGraph: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [query, setQuery] = useState('')
  const [queryContextKey, setQueryContextKey] = useState(historyContextKey)
  if (queryContextKey !== historyContextKey) {
    setQueryContextKey(historyContextKey)
    setQuery('')
  }
  const contentRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const commitListRef = useRef<HTMLDivElement>(null)
  const [filterFocused, setFilterFocused] = useState(false)
  const result = historyState.result
  const commits = useMemo(() => result?.items ?? [], [result])
  const loading = !result && historyState.status !== 'error'
  const showsFilter = !result || commits.length > 1
  const hasQuery = query.trim() !== ''
  const visibleCommits = useMemo(() => filterHistoryCommits(commits, query), [commits, query])
  const commitsById = useMemo(() => new Map(commits.map((item) => [item.id, item])), [commits])
  const showsLatestNote = !!result?.hasMore && !hasQuery
  const commitListScrolls =
    commits.length > 1 && visibleCommits.length + (showsLatestNote ? 1 : 0) > COMMIT_LIST_ROWS
  useLayoutEffect(() => {
    // The filter leaves once 0 or 1 commits load; keep focus in the menu, on the checked row if any.
    const content = contentRef.current
    if (!showsFilter && content && !content.contains(document.activeElement)) {
      const row =
        content.querySelector<HTMLElement>('[aria-checked="true"]') ??
        content.querySelector<HTMLElement>(MENU_ITEM_SELECTOR)
      row?.focus()
    }
  }, [showsFilter])
  const filterLabel = t(
    'auto.components.right.sidebar.SourceControl.scopeFilterCommits',
    'Filter commits'
  )

  const emptyNote =
    historyState.status === 'error' ? (
      <div className="flex items-center gap-2 px-2.5 py-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={historyState.error}>
          {t(
            'auto.components.right.sidebar.SourceControl.scopeCommitsFailed',
            "Couldn't load commits."
          )}
        </span>
        <DropdownMenuItem
          className="shrink-0"
          onSelect={(event) => {
            // Retry in place; closing the menu would hide the result it fetches.
            event.preventDefault()
            onRetry()
          }}
        >
          {t('auto.components.right.sidebar.SourceControl.scopeRetryCommits', 'Retry')}
        </DropdownMenuItem>
      </div>
    ) : (
      <div className={MENU_NOTE_CLASS}>
        {result?.branch
          ? t(
              'auto.components.right.sidebar.SourceControl.scopeNoBranchCommitsYet',
              'No commits on this branch yet'
            )
          : t('auto.components.right.sidebar.SourceControl.scopeNoCommitsYet', 'No commits yet')}
      </div>
    )

  let commitRows: React.ReactNode
  if (loading) {
    commitRows = (
      <>
        <DropdownMenuSeparator />
        <div
          role="group"
          aria-busy="true"
          aria-label={t(
            'auto.components.right.sidebar.SourceControl.scopeLoadingCommits',
            'Loading commits…'
          )}
        >
          <CommitRowsLoading />
        </div>
      </>
    )
  } else if (commits.length === 0) {
    commitRows = (
      <>
        <DropdownMenuSeparator />
        {emptyNote}
      </>
    )
  } else if (commits.length === 1) {
    commitRows = (
      <CommitRow
        value={`commit:${commits[0].id}`}
        label={commits[0].subject}
        age={commitAge(commits[0], intlLocale)}
      />
    )
  } else {
    commitRows = (
      <>
        <DropdownMenuSeparator />
        {/* Ten 24px rows, then the list scrolls; Git Graph stays pinned below it. */}
        <div ref={commitListRef} className="max-h-60 overflow-y-auto scrollbar-sleek">
          {visibleCommits.map((item, index) => (
            <CommitRow
              searchDefault={filterFocused && hasQuery && index === 0}
              key={item.id}
              value={`commit:${item.id}`}
              label={item.subject}
              age={commitAge(item, intlLocale)}
            />
          ))}
          {hasQuery && visibleCommits.length === 0 ? (
            <div className={MENU_NOTE_CLASS}>
              {t(
                'auto.components.right.sidebar.SourceControl.scopeNoMatchingCommits',
                'No matching commits'
              )}
            </div>
          ) : null}
          {showsLatestNote ? (
            <div className={MENU_NOTE_CLASS}>
              {t(
                'auto.components.right.sidebar.SourceControl.scopeShowingLatestCommits',
                'Showing latest {{count}} commits',
                { count: commits.length }
              )}
            </div>
          ) : null}
        </div>
      </>
    )
  }

  return (
    <DropdownMenuContent
      ref={contentRef}
      align="start"
      density="compact"
      collisionPadding={8}
      className="w-[min(320px,var(--radix-dropdown-menu-content-available-width))]"
      style={rowWidth ? { width: Math.min(320, rowWidth - 8) } : undefined}
      data-testid="source-control-change-scope-menu"
      onKeyDownCapture={(event) => moveThroughCommitFilter(event, filterRef.current)}
      onOpenAutoFocus={(event) => {
        // Start in the filter so typing narrows at once; without one, on the checked row like a native select.
        const content = event.currentTarget
        const target =
          filterRef.current ??
          (content instanceof HTMLElement
            ? content.querySelector<HTMLElement>('[aria-checked="true"]')
            : null)
        if (target) {
          event.preventDefault()
          target.focus()
        }
      }}
    >
      {showsFilter ? (
        <div className={cn(SWITCHER_SEARCH.row, '-mx-1.5 -mt-1.5 mb-1')}>
          <Search className={cn('shrink-0', SWITCHER_SEARCH.icon)} />
          <input
            ref={filterRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setFilterFocused(true)}
            onBlur={() => setFilterFocused(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Tab') {
                return
              }
              // Keep menu typeahead from moving focus off the field while typing.
              event.stopPropagation()
              if (event.key === 'Enter' && hasQuery && !isImeOwnedKeyboardEvent(event)) {
                event.preventDefault()
                commitListRef.current
                  ?.querySelector<HTMLElement>('[role="menuitemradio"]:not([data-disabled])')
                  ?.click()
              }
            }}
            placeholder={filterLabel}
            aria-label={filterLabel}
            className={cn(
              SWITCHER_SEARCH.input,
              'bg-transparent outline-none placeholder:text-muted-foreground'
            )}
          />
        </div>
      ) : null}
      <DropdownMenuRadioGroup
        value={changeScopeKey(scope)}
        onValueChange={(value) => {
          if (value === 'all') {
            onScopeChange(ALL_CHANGES_SCOPE)
            return
          }
          const commit = commitsById.get(value.slice('commit:'.length))
          if (commit && result) {
            onScopeChange(commitScopeFromPage(commit, result))
          }
        }}
      >
        {/* Outside the scroller; while it scrolls, reserve the same gutter so every check shares one edge. */}
        <div
          className={
            commitListScrolls ? 'overflow-y-hidden scrollbar-sleek [scrollbar-gutter:stable]' : ''
          }
        >
          <CommitRow
            value="all"
            label={t('auto.components.right.sidebar.SourceControl.scopeAllCommits', 'All commits')}
            age=""
          />
        </div>
        {commitRows}
      </DropdownMenuRadioGroup>
      {commits.length > 0 && historyState.status === 'error' ? emptyNote : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!graphSupported} onSelect={onOpenGitGraph}>
        <GitGraph className="size-3.5 text-muted-foreground" />
        {t(
          'auto.components.right.sidebar.SourceControl.scopeOlderHistory',
          'Older history in Git Graph'
        )}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}
