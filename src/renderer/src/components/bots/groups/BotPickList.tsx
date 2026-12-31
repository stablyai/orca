import { Button } from '@/components/ui/button'
// Picking bots in a dialog, in rows like the sidebar's: a picked one takes the sidebar's selected fill and a
// check that pops in. A filter shows once the list no longer fits at a glance. New group and Import use it.
import React, { useEffect, useRef } from 'react'
import { Check, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { matchBotSearchText } from '#shared/bots/sidebar/bot-sidebar-search'

// A filter appears once the list no longer fits at a glance.
export const FILTER_FROM = 10

/** Rows whose name matches the filter text, as Search bots does: case and accents aside. */
export function filterByName<T>(
  items: readonly T[],
  query: string,
  name: (item: T) => string
): T[] {
  return query.trim()
    ? items.filter((item) => matchBotSearchText(name(item), query) !== null)
    : [...items]
}

export function BotPickFilter({
  value,
  label,
  autoFocus,
  inputRef,
  onChange,
  onFocus,
  compact,
  quiet,
  flush
}: {
  value: string
  /** What the field searches; bots unless given. */
  label?: string
  autoFocus?: boolean
  inputRef?: React.Ref<HTMLInputElement>
  onChange: (value: string) => void
  onFocus?: () => void
  compact?: boolean
  /** No fill or focus halo, matching a folder dialog's name field. */
  quiet?: boolean
  /** Aligns search glass and text with a borderless 28px-avatar row rail. */
  flush?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const text = label ?? t('bots.groups.filter', 'Filter bots')
  return (
    <div className={compact ? 'relative shrink-0' : 'relative mb-2'}>
      <Search
        className={cn(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
          flush ? 'left-[7px] size-3.5' : compact ? 'left-4.5 size-4' : 'left-2.5 size-3'
        )}
      />
      <Input
        ref={inputRef}
        autoFocus={autoFocus}
        density="compact"
        inset={flush ? 'sidebarSearchIcon' : compact ? 'wideLeadingIcon' : 'leadingIcon'}
        focusFeedback={quiet ? 'border' : 'default'}
        className={cn(flush ? 'h-8' : compact && 'h-8.5')}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        placeholder={text}
        aria-label={text}
        autoComplete="off"
      />
    </div>
  )
}

/** The rows' scrolling box. */
export function BotPickRows({
  role,
  labelledBy,
  compact,
  children
}: {
  /** Unset when a RadioGroup inside carries the role. */
  role?: 'group'
  labelledBy?: string
  compact?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role={role}
      aria-labelledby={labelledBy}
      className={cn(
        'scrollbar-sleek flex flex-col overflow-y-auto',
        compact
          ? 'min-h-0 max-h-64 gap-1 rounded-md border border-border p-1'
          : '-mx-1.5 max-h-80 gap-1 px-1.5 py-1'
      )}
    >
      {children}
    </div>
  )
}

const BOT_PICK_POP_EASING = 'cubic-bezier(0.34, 1.56, 0.64, 1)'

/** Pops `el` in, as New group's faces and checks do. */
function popIn(el: HTMLElement | null, duration = 320): void {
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
  detail,
  on,
  pop,
  indicator = 'badge',
  flush = false,
  trailing,
  ...button
}: {
  picture: React.ReactNode
  name: string
  detail?: string | null
  /** Picked: the selected look and the check. */
  on: boolean
  /** Pop the check in: it was just picked. */
  pop?: boolean
  indicator?: 'badge' | 'checkbox'
  /** Compact 40px row height for borderless flush pickers. */
  flush?: boolean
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
      className={cn(
        'flex w-full shrink-0 items-center border border-transparent px-2 text-left transition-[background-color,border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50',
        flush ? 'h-10' : 'h-11',
        // High contrast drops fills, so there a line marks the picked rows alone.
        on
          ? !flush && 'bg-worktree-sidebar-accent/70'
          : 'disabled:opacity-50 forced-colors:border-[Canvas]',
        indicator === 'checkbox'
          ? cn(
              'gap-2 rounded-md focus-visible:ring-inset',
              (flush || !on) && 'hover:bg-accent',
              flush && 'aria-checked:bg-accent'
            )
          : cn('gap-2.5 rounded-lg', !on && 'worktree-sidebar-card-hover')
      )}
    >
      <span className="relative shrink-0">
        {picture}
        {on && indicator === 'badge' ? (
          <span
            ref={check}
            className={cn(
              'absolute -right-1.5 -bottom-1.5 flex size-3.5 items-center justify-center rounded-full text-primary-foreground',
              button.disabled ? 'bg-muted-foreground/70' : 'bg-primary'
            )}
            style={{ boxShadow: '0 0 0 2px var(--dialog-surface)' }}
          >
            <Check className="size-2.5" strokeWidth={3} />
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-5" title={name}>
          {name}
        </span>
        {detail ? (
          <span className="truncate text-xs leading-4 text-muted-foreground" title={detail}>
            {detail}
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

export function BotPickNoMatches({
  filterRef,
  onChange
}: {
  filterRef: React.RefObject<HTMLInputElement | null>
  onChange: (query: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
      <span role="status">{t('bots.search.noMatches', 'No matches')}</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => {
          onChange('')
          filterRef.current?.focus()
        }}
      >
        {t('bots.templates.clearSearch', 'Clear search')}
      </Button>
    </div>
  )
}
