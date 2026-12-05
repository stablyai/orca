import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotSearchRange } from '../../../../shared/bots/bot-sidebar-search'
import { BotSearchMarked } from './BotSearchMarked'
import type { BotPickSearch } from './use-bot-pick-search'

export function BotPickRows<T>({
  search,
  role,
  label,
  labelledBy,
  compact,
  before,
  after,
  children
}: {
  search: BotPickSearch<T>
  /** Unset when a RadioGroup inside carries the role. */
  role?: 'group'
  label?: string
  labelledBy?: string
  compact?: boolean
  before?: React.ReactNode
  after?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const box = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const focusedPlainKey = useRef<string | null>(null)
  const [unfilteredHeight, setUnfilteredHeight] = useState(0)
  const plainRows = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return
    }
    return () => {
      const focused = node.ownerDocument.activeElement
      if (focused instanceof HTMLElement && node.contains(focused)) {
        focusedPlainKey.current = focused.dataset.botPickKey ?? null
      }
    }
  }, [])

  useLayoutEffect(() => {
    if (search.searching && focusedPlainKey.current !== null) {
      const key = focusedPlainKey.current
      focusedPlainKey.current = null
      search.focusFromRow(key)
    }
  }, [search])

  useLayoutEffect(() => {
    const node = box.current
    if (!node || !search.searching || search.filtering) {
      return
    }
    const measure = (): void => setUnfilteredHeight(node.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [search.filtering, search.searching])

  const { activeId, input } = search
  useLayoutEffect(() => {
    const scroll = viewport.current
    if (!scroll || !activeId || scroll.ownerDocument.activeElement !== input.current) {
      return
    }
    const row = scroll.ownerDocument.getElementById(activeId)
    if (!row) {
      return
    }
    const bounds = scroll.getBoundingClientRect()
    const option = row.getBoundingClientRect()
    if (option.top < bounds.top) {
      scroll.scrollTop += option.top - bounds.top
    } else if (option.bottom > bounds.bottom) {
      scroll.scrollTop += option.bottom - bounds.bottom
    }
  }, [activeId, input, search.results])

  const searchLabel = t('bots.picker.search', 'Search bots')
  const clearLabel = t('bots.picker.clear', 'Clear search')
  return (
    <div className={compact ? 'flex min-h-0 flex-col' : undefined}>
      <div
        ref={box}
        // Filtering keeps the whole bordered box, so neither its edge nor what follows moves.
        style={search.filtering ? { minHeight: unfilteredHeight } : undefined}
        className={cn(
          'group/bot-picker has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-muted-foreground',
          compact
            ? 'flex min-h-0 flex-col rounded-md border border-border'
            : 'rounded-lg border border-input'
        )}
      >
        {search.searching ? (
          <div className={cn('shrink-0 border-b', compact ? 'border-border' : 'border-input')}>
            <div className={compact ? 'flex h-8.5' : 'flex h-9'}>
              <label
                htmlFor={search.inputProps.id}
                className={cn(
                  'flex shrink-0 cursor-text items-center text-muted-foreground',
                  compact ? 'w-11 pl-4' : 'w-[53px] pl-[21px]'
                )}
              >
                <Search className="size-4" />
              </label>
              <Input
                {...search.inputProps}
                surface="embedded"
                placeholder={searchLabel}
                aria-label={searchLabel}
                autoComplete="off"
              />
              <div className="grid w-10 shrink-0 place-items-center">
                {search.query ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={clearLabel}
                    data-bot-pick-clear={search.inputProps.id}
                    onClick={search.clear}
                  >
                    <X />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        <div
          ref={viewport}
          className={cn(
            'scrollbar-sleek flex min-h-0 flex-col overflow-y-auto',
            compact ? 'max-h-58 p-1' : 'max-h-75 gap-0.5 p-1.5'
          )}
        >
          {before}
          {search.searching ? (
            <div
              key="options"
              id={search.listId}
              role="listbox"
              aria-label={label}
              aria-labelledby={labelledBy}
              aria-multiselectable={search.multiple || undefined}
              className={cn('grid shrink-0 grid-cols-1', !compact && 'gap-0.5')}
            >
              {children}
            </div>
          ) : (
            <div
              key="plain"
              ref={plainRows}
              role={role}
              aria-labelledby={role ? labelledBy : undefined}
              className={cn('grid shrink-0 grid-cols-1', !compact && 'gap-0.5')}
            >
              {children}
            </div>
          )}
          {search.filtering && search.results.length === 0 ? (
            <div className="grid justify-items-center gap-1 px-2 py-3 text-center text-sm text-muted-foreground">
              <p className="max-w-full wrap-anywhere">
                {t('bots.picker.noMatch', 'No bots match “{{query}}”', {
                  query: search.query.trim()
                })}
              </p>
              <Button
                type="button"
                variant="link"
                size="sm"
                data-bot-pick-clear={search.inputProps.id}
                onClick={search.clear}
              >
                {clearLabel}
              </Button>
            </div>
          ) : null}
          {after}
        </div>
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {search.announceCount ? search.resultCount : null}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        <span key={search.announcementId}>{search.announcement}</span>
      </div>
    </div>
  )
}

export const BOT_PICK_POP_EASING = 'cubic-bezier(0.34, 1.56, 0.64, 1)'

/** Pops `el` in, as New group's faces and checks do. */
export function popIn(el: HTMLElement | null, duration = 320): void {
  if (el && !readPrefersReducedMotion()) {
    el.animate(
      [
        { transform: 'scale(0.4)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1 }
      ],
      { duration, easing: BOT_PICK_POP_EASING }
    )
  }
}

export function BotPickRow({
  picture,
  name,
  nameRanges,
  detail,
  detailRanges,
  active,
  pickKey,
  on,
  pop,
  indicator = 'badge',
  trailing,
  ...button
}: {
  picture: React.ReactNode
  name: string
  nameRanges?: readonly BotSearchRange[]
  detail?: string | null
  detailRanges?: readonly BotSearchRange[]
  active?: boolean
  pickKey?: string
  /** Picked: the selected look and the check. */
  on: boolean
  /** Pop the check in: it was just picked. */
  pop?: boolean
  indicator?: 'badge' | 'checkbox'
  trailing?: React.ReactNode
} & Omit<React.ComponentPropsWithRef<'button'>, 'type' | 'className'>): React.JSX.Element {
  const check = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (pop) {
      popIn(check.current)
    }
  }, [pop])
  return (
    <button
      type="button"
      {...button}
      data-bot-pick-key={pickKey}
      data-bot-pick-active={active || undefined}
      data-worktree-card-surface={indicator === 'badge' ? '' : undefined}
      data-worktree-card-selected={indicator === 'badge' && on ? '' : undefined}
      className={cn(
        'flex w-full shrink-0 items-center border border-transparent px-2 text-left outline-none transition-[background-color,border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50',
        'group-has-[input:focus]/bot-picker:data-[bot-pick-active=true]:outline-2 group-has-[input:focus]/bot-picker:data-[bot-pick-active=true]:-outline-offset-2 group-has-[input:focus]/bot-picker:data-[bot-pick-active=true]:outline-solid group-has-[input:focus]/bot-picker:data-[bot-pick-active=true]:outline-muted-foreground',
        indicator === 'checkbox'
          ? 'h-11 gap-2 rounded-md hover:bg-accent focus-visible:ring-inset aria-checked:bg-accent aria-selected:bg-accent'
          : 'worktree-sidebar-card-hover gap-2.5 rounded-lg py-1.5'
      )}
    >
      <span className="relative shrink-0">
        {picture}
        {on && indicator === 'badge' ? (
          <span
            ref={check}
            className="absolute -right-1.5 -bottom-1.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground"
            style={{ boxShadow: '0 0 0 2px var(--dialog-surface)' }}
          >
            <Check className="size-2.5" strokeWidth={3} />
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-5" title={name}>
          <BotSearchMarked text={name} ranges={nameRanges} />
        </span>
        {detail ? (
          <span className="truncate text-xs leading-4 text-muted-foreground" title={detail}>
            <BotSearchMarked text={detail} ranges={detailRanges} />
          </span>
        ) : null}
      </span>
      {trailing}
      {indicator === 'checkbox' ? (
        <span
          aria-hidden
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded-sm border',
            on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground'
          )}
        >
          {on ? (
            <span ref={check}>
              <Check className="size-3" />
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  )
}
