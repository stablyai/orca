import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useEffect, useRef, useState, useCallback, useId } from 'react'
import { createPortal } from 'react-dom'
import { ChevronUp, ChevronDown, X, CaseSensitive, Regex } from 'lucide-react'
import type { ISearchResultChangeEvent, SearchAddon } from '@xterm/addon-search'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import type { SearchState } from '@/components/terminal-pane/input/keyboard/terminal-keyboard-shortcut-matching'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getFindRequestQuery } from '@/lib/text-search/find-query-bounds'
import { useReservePaneTopSpace } from '../appearance/pane-top-banner/PaneTopWarningBanner'
import { safeFind } from '#shared/terminal/search/terminal-search-safe-find'
import { buildTerminalSearchOptions } from '#shared/terminal/search/terminal-search-options'

type TerminalSearchProps = {
  isOpen: boolean
  onClose: () => void
  searchAddon: SearchAddon | null
  searchStateRef: React.RefObject<SearchState>
  inputRef?: React.RefObject<HTMLInputElement | null>
}

type TerminalSearchBarProps = TerminalSearchProps & {
  query: string
  onQueryChange: (query: string) => void
  caseSensitive: boolean
  onToggleCaseSensitive: () => void
  regex: boolean
  onToggleRegex: () => void
}

// xterm uses index -1 when the active match is past its highlight limit.
const EMPTY_RESULTS: ISearchResultChangeEvent = { resultIndex: -1, resultCount: 0 }

function clearTerminalSearch(searchAddon: SearchAddon | null): void {
  if (!searchAddon) {
    return
  }
  searchAddon.clearDecorations()
  // Why: xterm keeps the active match selected after decorations are cleared.
  searchAddon.findNext('')
}

function validPattern(query: string): boolean {
  try {
    RegExp(query)
    return true
  } catch {
    return false
  }
}

function formatMatchStatus(results: ISearchResultChangeEvent, t: Translate): string {
  if (results.resultCount === 0) {
    return t('auto.components.TerminalSearch.10e039b591', 'No results')
  }
  return results.resultIndex === -1
    ? `${results.resultCount}+`
    : `${results.resultIndex + 1}/${results.resultCount}${results.hasMoreResults ? '+' : ''}`
}

function FindButton({
  label,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={label} {...props} />
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export default function TerminalSearchPortal({
  container,
  ...props
}: TerminalSearchProps & { container: HTMLElement | null }): React.ReactPortal | null {
  // The Find controls belong to the tab, while each portal searches its own pane.
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regex, setRegex] = useState(false)
  return container
    ? createPortal(
        <TerminalSearch
          {...props}
          query={query}
          onQueryChange={setQuery}
          caseSensitive={caseSensitive}
          onToggleCaseSensitive={() => setCaseSensitive((value) => !value)}
          regex={regex}
          onToggleRegex={() => setRegex((value) => !value)}
        />,
        container
      )
    : null
}

function TerminalSearch({
  isOpen,
  onClose,
  searchAddon,
  searchStateRef,
  inputRef,
  query,
  onQueryChange,
  caseSensitive,
  onToggleCaseSensitive,
  regex,
  onToggleRegex
}: TerminalSearchBarProps): React.JSX.Element | null {
  const t = useTranslate()
  // Null until this pane is searched.
  const [results, setResults] = useState<ISearchResultChangeEvent | null>(null)
  const paneSearched = results !== null
  const hasSearchedRef = useRef(false)
  const statusId = useId()
  const ref = useReservePaneTopSpace(isOpen)
  const term = getFindRequestQuery(query)
  const error =
    term === null
      ? t('terminal.find.tooLong', 'Shorten search')
      : regex && !validPattern(term)
        ? t('terminal.find.invalidRegex', 'Invalid regex')
        : null
  const requestQuery = error ? null : term

  const searchOptions = useCallback(
    (incremental: boolean = false) =>
      buildTerminalSearchOptions({ caseSensitive, regex, incremental }),
    [caseSensitive, regex]
  )

  const findNext = useCallback(() => {
    if (searchAddon && requestQuery) {
      safeFind(
        (term, options) => searchAddon.findNext(term, options),
        requestQuery,
        searchOptions()
      )
    }
  }, [searchAddon, requestQuery, searchOptions])

  const findPrevious = useCallback(() => {
    if (searchAddon && requestQuery) {
      safeFind(
        (term, options) => searchAddon.findPrevious(term, options),
        requestQuery,
        searchOptions()
      )
    }
  }, [searchAddon, requestQuery, searchOptions])

  const handleInputRef = useCallback(
    (input: HTMLInputElement | null): void => {
      if (inputRef) {
        inputRef.current = input
      }
      // The bar remounts in the active pane; only opening it takes the keyboard.
      if (!searchStateRef.current.isOpen) {
        input?.focus()
        input?.select()
      }
    },
    [inputRef, searchStateRef]
  )

  // One addon subscription tracks both panel and keyboard navigation.
  useEffect(() => {
    if (!searchAddon) {
      return
    }
    const resultsSubscription = searchAddon.onDidChangeResults(setResults)
    const searchSubscription = searchAddon.onBeforeSearch(() => {
      hasSearchedRef.current = true
      setResults((current) => current ?? EMPTY_RESULTS)
    })
    return () => {
      resultsSubscription.dispose()
      searchSubscription.dispose()
      if (hasSearchedRef.current) {
        hasSearchedRef.current = false
        clearTerminalSearch(searchAddon)
      }
    }
  }, [searchAddon])

  useEffect(() => {
    // Global match-navigation shortcuts read the same query as the panel.
    const previousSearch = searchStateRef.current
    searchStateRef.current = { query: requestQuery ?? '', caseSensitive, regex, isOpen }

    if (!isOpen || !requestQuery) {
      if (hasSearchedRef.current) {
        clearTerminalSearch(searchAddon)
        hasSearchedRef.current = false
      }
      return
    }
    const optionsChanged =
      previousSearch.caseSensitive !== caseSensitive || previousSearch.regex !== regex
    if (
      (previousSearch.isOpen || !paneSearched) &&
      previousSearch.query === requestQuery &&
      !optionsChanged
    ) {
      // A query kept from another pane must not replace this pane's selection or scroll it.
      return
    }
    if (searchAddon) {
      if (optionsChanged) {
        // xterm can reuse highlights for the same query even after the matching options change.
        searchAddon.clearDecorations()
      }
      safeFind(
        (term, options) => searchAddon.findNext(term, options),
        requestQuery,
        searchOptions(true)
      )
    }
  }, [
    requestQuery,
    searchAddon,
    isOpen,
    caseSensitive,
    regex,
    searchStateRef,
    searchOptions,
    paneSearched
  ])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.stopPropagation()

      if (e.key === 'Escape') {
        onClose()
      }
    },
    [onClose]
  )

  // Why: stepping only from the input leaves Enter on a focused bar button to its native click.
  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter') {
        return
      }
      if (e.shiftKey) {
        findPrevious()
      } else {
        findNext()
      }
    },
    [findNext, findPrevious]
  )

  if (!isOpen) {
    return null
  }

  const placeholder = t('auto.components.TerminalSearch.e07012f26e', 'Search...')
  const unavailable = !requestQuery || !searchAddon || results?.resultCount === 0
  const matchStatus = requestQuery && results ? formatMatchStatus(results, t) : null

  return (
    <div
      ref={ref}
      data-terminal-search-root
      role="search"
      className="pointer-events-none absolute top-[var(--orca-pane-top-banner-offset,0px)] right-0 z-50 w-[calc(372px+1rem)] max-w-full p-2"
      onKeyDown={handleKeyDown}
    >
      <div className="@container pointer-events-auto rounded-lg border border-border bg-popover px-2 py-1 text-popover-foreground shadow-floating">
        <div className="grid grid-cols-1 items-center gap-1 @[19rem]:grid-cols-[minmax(0,1fr)_auto]">
          <div className="flex min-w-0 items-center gap-1">
            <ImeInput
              ref={handleInputRef}
              onKeyDown={handleInputKeyDown}
              type="text"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder={placeholder}
              aria-label={placeholder}
              aria-invalid={!!error}
              aria-describedby={statusId}
              className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
            />
            <FindButton
              variant={caseSensitive ? 'secondary' : 'ghost'}
              aria-pressed={caseSensitive}
              onClick={onToggleCaseSensitive}
              label={t('auto.components.TerminalSearch.90c61387d9', 'Case sensitive')}
            >
              <CaseSensitive className="size-3.5" />
            </FindButton>
            <FindButton
              variant={regex ? 'secondary' : 'ghost'}
              aria-pressed={regex}
              onClick={onToggleRegex}
              label={t('auto.components.TerminalSearch.42e466b9f1', 'Regex')}
            >
              <Regex className="size-3.5" />
            </FindButton>
          </div>
          <div className="flex min-w-0 items-center gap-1 @[19rem]:max-w-48">
            <span
              id={statusId}
              role="status"
              title={error ?? matchStatus ?? undefined}
              className={cn(
                'min-w-0 flex-1 truncate text-xs tabular-nums @[19rem]:w-20 @[19rem]:flex-none @[19rem]:pr-1 @[19rem]:text-right',
                error ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {error ?? matchStatus}
            </span>
            <FindButton
              disabled={unavailable}
              onClick={findPrevious}
              label={t('auto.components.TerminalSearch.0f3066256e', 'Previous match')}
            >
              <ChevronUp className="size-3.5" />
            </FindButton>
            <FindButton
              disabled={unavailable}
              onClick={findNext}
              label={t('auto.components.TerminalSearch.7cb40c04eb', 'Next match')}
            >
              <ChevronDown className="size-3.5" />
            </FindButton>
            <div className="mx-0.5 h-4 w-px shrink-0 bg-border" />
            <FindButton
              onClick={onClose}
              label={t('auto.components.TerminalSearch.db234b7519', 'Close')}
            >
              <X className="size-3.5" />
            </FindButton>
          </div>
        </div>
      </div>
    </div>
  )
}
