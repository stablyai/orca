import { Check } from 'lucide-react'
import React, { useContext, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { UsageListContext } from '../usage/UsageLimitLines'
import { useUsageReadingSurface } from '../usage/UsageReadingTooltip'
import { PausedAccountBadge } from '../../settings/accounts/paused-account-badge'

// Check, name, then usage. Limits take the list's columns; a note keeps its own width; the rest goes below.
const USAGE_LIST_CELLS_CLASS =
  'col-span-full grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 has-data-usage-limits:grid-cols-subgrid [&>*:nth-child(n+3)]:pointer-events-auto @max-[320px]:[&>*:nth-child(n+2)]:col-[2/-1] @max-[320px]:[&>span]:justify-start @max-[240px]:grid-cols-[0px_minmax(0,1fr)_auto] @max-[240px]:gap-x-1'

export function AccountSwitchRowItem({
  label,
  detail,
  active,
  paused = false,
  children,
  action,
  footer,
  className,
  onFocus,
  onBlur,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuItem>, 'children'> & {
  label: string
  /** Secondary line, e.g. workspace or the ID that tells same-email accounts apart. */
  detail?: string | null
  active: boolean
  paused?: boolean
  /** Usage: a fixed-width right column, or every limit on the account list's own columns. */
  children?: React.ReactNode
  /** Rendered beside the item, not inside it, so its own menu item stays separately focusable. */
  action?: React.ReactNode
  /** Account list only: under the row, for its own menu items such as Use reset. */
  footer?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const inSurface = useUsageReadingSurface()
  const inUsageList = useContext(UsageListContext) !== null
  const fullName = detail ? `${label}\n${detail}` : label
  const [keyboardFocused, setKeyboardFocused] = useState(false)
  return (
    // Why the wrapper owns the fill: the row and its action are two menu items that must hover as one.
    <div
      data-current={active ? 'true' : undefined}
      data-paused={paused ? 'true' : undefined}
      className={cn(
        'flex items-center rounded-[8px] data-[current=true]:bg-accent not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-black/8 not-data-[current=true]:has-[[data-highlighted]]:bg-black/8 dark:not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-white/14 dark:not-data-[current=true]:has-[[data-highlighted]]:bg-white/14',
        inUsageList &&
          'flex-wrap has-data-usage-limits:grid has-data-usage-limits:grid-cols-subgrid @max-[240px]:gap-x-1 data-[current=true]:has-[[data-current]:focus-visible]:inset-ring data-[current=true]:has-[[data-current]:focus-visible]:inset-ring-muted-foreground'
      )}
    >
      <DropdownMenuItem
        // Why: a title on the whole row would open beside the usage tooltip, so there the name has it.
        title={inSurface ? undefined : fullName}
        {...props}
        onFocus={(event) => {
          onFocus?.(event)
          if (paused) {
            const byKeyboard = isKeyboardOrVirtualFocus()
            if (byKeyboard) {
              // Why: Radix closes other tooltips on this event, but not when a controlled one opens.
              document.dispatchEvent(new CustomEvent('tooltip.open'))
            }
            setKeyboardFocused(byKeyboard)
          }
        }}
        onBlur={(event) => {
          onBlur?.(event)
          setKeyboardFocused(false)
        }}
        aria-current={active ? 'true' : undefined}
        data-current={active ? 'true' : undefined}
        variant="account-row"
        className={cn(
          'min-w-0 flex-1',
          inUsageList &&
            'col-span-full has-data-usage-limits:grid has-data-usage-limits:grid-cols-subgrid',
          className
        )}
      >
        <div
          className={
            inUsageList
              ? cn(USAGE_LIST_CELLS_CLASS, paused && '[&>*:nth-child(n+3)]:opacity-60')
              : 'contents'
          }
        >
          <span className={cn('flex w-4 shrink-0 justify-center', paused && 'opacity-60')}>
            {active ? (
              <>
                <Check className="size-3.5" />
                <span className="sr-only">
                  {t('auto.components.status.bar.StatusBar.ff0fbe9311', 'Active')}
                </span>
              </>
            ) : null}
          </span>
          <span className={cn('flex min-w-0 flex-1 flex-col', inUsageList && '@max-[240px]:pl-5')}>
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                title={inSurface ? fullName : undefined}
                className={cn(
                  'min-w-0 truncate',
                  inSurface && 'pointer-events-auto',
                  paused && 'opacity-60'
                )}
              >
                {label}
              </span>
              {paused ? <PausedAccountBadge keyboardOpen={keyboardFocused} /> : null}
            </span>
            {detail ? (
              <span
                className={cn('truncate text-2xs text-muted-foreground', paused && 'opacity-60')}
              >
                {detail}
              </span>
            ) : null}
          </span>
          {/* Why: a disabled (current) row drops hit testing, which would hide its meters' hover reasons. */}
          {inUsageList ? (
            children
          ) : children ? (
            <div
              className={cn(
                'pointer-events-auto w-1/2 max-w-48 shrink-0 text-xs',
                paused && 'opacity-60'
              )}
            >
              {children}
            </div>
          ) : null}
        </div>
      </DropdownMenuItem>
      {action ? (
        <div className={cn('shrink-0', inUsageList && 'col-span-full justify-self-end')}>
          {action}
        </div>
      ) : null}
      {footer ? (
        <div className="col-span-full basis-full pr-2.5 pb-1.5 pl-[34px] @max-[240px]:pl-2.5">
          {footer}
        </div>
      ) : null}
    </div>
  )
}
