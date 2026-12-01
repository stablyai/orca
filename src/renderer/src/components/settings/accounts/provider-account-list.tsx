import { useLayoutEffect, useRef, useState } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { SortableAccountRows, type SavedAccountReorder } from './sortable-account-rows'

export function AccountRowActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  pending = false,
  destructive = false,
  className
}: {
  icon: React.ReactNode
  label: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  pending?: boolean
  destructive?: boolean
  className?: string
}): React.JSX.Element {
  const isDisabled = disabled || pending
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* aria-disabled keeps the button focusable/hoverable for tooltip access while guarding activation. */}
        <Button
          variant={destructive ? 'ghost-muted-destructive' : 'ghost-muted'}
          size="icon-xs"
          onClick={(event) => {
            if (isDisabled) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            onClick(event)
          }}
          aria-disabled={isDisabled || undefined}
          aria-label={label}
          className={cn('size-[26px] aria-disabled:cursor-default', className)}
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function SavedAccountList<T extends { id: string }>({
  accounts,
  getSearchText,
  renderAccount,
  emptyState,
  resetKey,
  t = translate,
  searchPlaceholder,
  searchAriaLabel,
  className,
  reorder
}: {
  accounts: readonly T[]
  getSearchText: (account: T) => string
  renderAccount: (account: T, orderHandle?: React.ReactNode) => React.ReactNode
  emptyState?: React.ReactNode
  resetKey?: string
  t?: Translate
  searchPlaceholder?: string
  searchAriaLabel?: string
  className?: string
  reorder?: SavedAccountReorder<T>
}): React.JSX.Element | null {
  if (accounts.length === 0) {
    return emptyState ? <>{emptyState}</> : null
  }

  // Keying by resetKey (and unmounting at 0 accounts) discards search state cleanly on scope switches.
  return (
    <SavedAccountListBody
      key={resetKey ?? 'default'}
      accounts={accounts}
      getSearchText={getSearchText}
      renderAccount={renderAccount}
      t={t}
      searchPlaceholder={searchPlaceholder}
      searchAriaLabel={searchAriaLabel}
      className={className}
      reorder={reorder}
    />
  )
}

function normalizeSearchValue(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

type ScrollEdges = { above: boolean; below: boolean }

function readScrollEdges(el: HTMLElement, current: ScrollEdges): ScrollEdges {
  const next = {
    above: el.scrollTop > 1,
    below: el.scrollTop + el.clientHeight < el.scrollHeight - 1
  }
  return next.above === current.above && next.below === current.below ? current : next
}

// Isolates scroll-edge state so fade transitions never re-render account row children.
function AccountListScroller({ children }: { children: React.ReactNode }): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState<ScrollEdges>({ above: false, below: false })

  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) {
      return
    }
    const update = (): void => setEdges((current) => readScrollEdges(el, current))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [children])

  const fadeEdge =
    edges.above && edges.below ? 'both' : edges.above ? 'top' : edges.below ? 'bottom' : undefined

  return (
    <div
      ref={listRef}
      data-account-scroll-list=""
      data-scroll-fade={fadeEdge}
      onScroll={(event) => {
        const el = event.currentTarget
        setEdges((current) => readScrollEdges(el, current))
      }}
      className="-mr-3 max-h-[296px] scroll-py-4 space-y-2 overflow-y-auto pr-1.5 account-list-scrollbar"
    >
      {children}
    </div>
  )
}

function SavedAccountListBody<T extends { id: string }>({
  accounts,
  getSearchText,
  renderAccount,
  t,
  searchPlaceholder,
  searchAriaLabel,
  className,
  reorder
}: {
  accounts: readonly T[]
  getSearchText: (account: T) => string
  renderAccount: (account: T, orderHandle?: React.ReactNode) => React.ReactNode
  t: Translate
  searchPlaceholder?: string
  searchAriaLabel?: string
  className?: string
  reorder?: SavedAccountReorder<T>
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const trimmedQuery = query.trim()
  const normalizedQuery = normalizeSearchValue(trimmedQuery)
  const filteredAccounts = normalizedQuery
    ? accounts.filter((account) =>
        normalizeSearchValue(getSearchText(account)).includes(normalizedQuery)
      )
    : accounts
  const canReorder = reorder && accounts.length > 1 && !normalizedQuery

  const placeholder = searchPlaceholder ?? t('accounts.search.placeholder', 'Search accounts…')
  const ariaLabel = searchAriaLabel ?? t('accounts.search.ariaLabel', 'Search accounts')
  const liveStatus = trimmedQuery
    ? filteredAccounts.length === 0
      ? t('accounts.search.noMatches', 'No accounts match “{{value0}}”', { value0: trimmedQuery })
      : t('accounts.search.resultsStatus', '{{value0}} of {{value1}} accounts', {
          value0: filteredAccounts.length,
          value1: accounts.length
        })
    : ''

  return (
    <div className={cn('@container space-y-2', className)}>
      <div className="flex h-[34px] w-full items-center gap-2 rounded-md border border-border/70 bg-muted/20 pl-3 pr-2 transition-colors focus-within:border-foreground/50">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault()
              event.stopPropagation()
              setQuery('')
            }
          }}
          placeholder={placeholder}
          aria-label={ariaLabel}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <span
          aria-hidden="true"
          className="shrink-0 text-[11px] tabular-nums text-muted-foreground"
        >
          {trimmedQuery
            ? t('accounts.search.matchCount', '{{value0}} of {{value1}}', {
                value0: filteredAccounts.length,
                value1: accounts.length
              })
            : accounts.length}
        </span>
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
            aria-label={t('accounts.search.clear', 'Clear search')}
            className="grid size-[18px] shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3" />
          </button>
        ) : null}
      </div>
      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatus}
      </span>

      {filteredAccounts.length === 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          <span>
            {t('accounts.search.noMatches', 'No accounts match “{{value0}}”', {
              value0: trimmedQuery
            })}
          </span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            {t('accounts.search.clearButton', 'Clear')}
          </Button>
        </div>
      ) : (
        <AccountListScroller>
          {canReorder ? (
            <SortableAccountRows
              accounts={filteredAccounts}
              renderAccount={renderAccount}
              reorder={reorder}
              t={t}
            />
          ) : (
            filteredAccounts.map((account) => renderAccount(account))
          )}
        </AccountListScroller>
      )}
      {canReorder ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'accounts.order.hint',
            'When an account runs out, Orca continues on the next one in this order.'
          )}
        </p>
      ) : null}
    </div>
  )
}
