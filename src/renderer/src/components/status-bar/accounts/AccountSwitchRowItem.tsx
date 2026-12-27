import React, { useContext, useRef, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { UsageListContext } from '../usage/UsageLimitLines'
import { useUsageReadingSurface } from '../usage/UsageReadingTooltip'
import { AccountStateMark } from '../../provider-accounts/AccountStateMark'

// Check, name, then usage. Limits take the list's columns; a note keeps its own width; the rest goes below.
const USAGE_LIST_CELLS_CLASS =
  'col-span-full grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 has-data-usage-limits:grid-cols-subgrid [&>*:nth-child(n+3)]:pointer-events-auto @max-[440px]:[&>*:nth-child(n+2)]:col-[2/-1] @max-[440px]:[&>span:nth-child(n+3)]:justify-start @max-[240px]:gap-x-1'

const ADDRESS = /^(\S+)(@\S+)$/

export function AccountSwitchRowItem({
  label,
  detail,
  note,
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
  /** Account list only: the part of `detail` that stays in sight; the rest is on hover and spoken. */
  note?: string | null
  active: boolean
  paused?: boolean
  /** Usage: a fixed-width right column, or every limit on the account list's own columns. */
  children?: React.ReactNode
  /** Rendered beside the item, not inside it, so its own menu item stays separately focusable. */
  action?: React.ReactNode
  /** Account list only: under the row, for its own menu items such as Use reset. */
  footer?: React.ReactNode
}): React.JSX.Element {
  const inSurface = useUsageReadingSurface()
  const inUsageList = useContext(UsageListContext) !== null
  // An address runs onto a second line only at the @.
  const address = inUsageList ? ADDRESS.exec(label) : null
  const shownDetail = inUsageList ? note : detail
  const fullName = detail ? `${label}\n${detail}` : label
  const [keyboardFocused, setKeyboardFocused] = useState(false)
  const keyboardFrame = useRef(0)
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
        // Why: typing a letter finds the account's name, not the spoken status before it.
        textValue={label}
        {...props}
        onFocus={(event) => {
          onFocus?.(event)
          if (paused && isKeyboardOrVirtualFocus()) {
            // Why a frame: focus may scroll the row into view, and a scroll closes an open tooltip.
            keyboardFrame.current = requestAnimationFrame(() => {
              // Why: Radix closes other tooltips on this event, but not when a controlled one opens.
              document.dispatchEvent(new CustomEvent('tooltip.open'))
              setKeyboardFocused(true)
            })
          }
        }}
        onBlur={(event) => {
          onBlur?.(event)
          cancelAnimationFrame(keyboardFrame.current)
          setKeyboardFocused(false)
        }}
        aria-current={active ? 'true' : undefined}
        data-current={active ? 'true' : undefined}
        variant="account-row"
        className={cn(
          'min-w-0 flex-1',
          inUsageList && action && '@max-[240px]:basis-full',
          inUsageList &&
            'col-span-full py-1.5 has-data-usage-limits:grid has-data-usage-limits:grid-cols-subgrid',
          className
        )}
      >
        <div className={inUsageList ? USAGE_LIST_CELLS_CLASS : 'contents'}>
          <span className="flex w-4 shrink-0 justify-center">
            <AccountStateMark active={active} paused={paused} keyboardOpen={keyboardFocused} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              title={inSurface ? fullName : undefined}
              className={cn(
                'min-w-0',
                inSurface && 'pointer-events-auto',
                inUsageList
                  ? 'line-clamp-2 text-ellipsis wrap-anywhere @max-[440px]:line-clamp-none'
                  : 'truncate',
                address && 'whitespace-nowrap @max-[440px]:whitespace-normal'
              )}
            >
              {address ? (
                <>
                  {address[1]}
                  {/* Why inline: spoken-name code puts a space around an element whose display it cannot read. */}
                  <wbr className="whitespace-normal" style={{ display: 'inline' }} />
                  {address[2]}
                </>
              ) : (
                label
              )}
            </span>
            {shownDetail ? (
              <span
                aria-hidden={shownDetail !== detail || undefined}
                className={cn(
                  'text-2xs text-muted-foreground',
                  inUsageList ? 'wrap-anywhere' : 'truncate'
                )}
              >
                {shownDetail}
              </span>
            ) : null}
            {detail && shownDetail !== detail ? <span className="sr-only">{detail}</span> : null}
          </span>
          {/* Why: a disabled (current) row drops hit testing, which would hide its meters' hover reasons. */}
          {inUsageList ? (
            children
          ) : children ? (
            <div className="pointer-events-auto @container/usage w-1/2 max-w-48 shrink-0 text-xs">
              {children}
            </div>
          ) : null}
        </div>
      </DropdownMenuItem>
      {action ? (
        <div
          className={cn(
            'shrink-0',
            inUsageList &&
              'col-span-full justify-self-end @max-[240px]:-mt-1 @max-[240px]:pb-px @max-[240px]:pl-5'
          )}
        >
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
