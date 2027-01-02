import { Check } from 'lucide-react'
import React, { createContext, useContext, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useUsageReadingSurface } from '../usage/UsageReadingTooltip'
import { PausedAccountBadge } from '../../settings/accounts/paused-account-badge'
import {
  formatAccountHoverTitle,
  type AccountUsageRowLayout
} from './account-usage-list-presentation'

export const AccountUsageRowLayoutContext = createContext<AccountUsageRowLayout>('default')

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
  /** Usage shown in the fixed-width right column so rows line up. */
  children?: React.ReactNode
  /** Rendered beside the item, not inside it, so its own menu item stays separately focusable. */
  action?: React.ReactNode
  footer?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const inSurface = useUsageReadingSurface()
  const rowLayout = useContext(AccountUsageRowLayoutContext)
  const fullName = formatAccountHoverTitle(label, detail)
  const [keyboardFocused, setKeyboardFocused] = useState(false)
  if (rowLayout === 'single-account' && !paused && !action) {
    return (
      <div data-current={active ? 'true' : undefined} className="flex flex-col px-2.5 py-1">
        <span className="sr-only">{fullName}</span>
        {children ? (
          <div className="pointer-events-auto @container/usage flex min-h-7 w-full flex-col justify-center text-xs transition-[height] duration-150 ease-out [interpolate-size:allow-keywords] motion-reduce:transition-none">
            {children}
          </div>
        ) : null}
        {footer ? <div className="pt-1.5 pb-0.5">{footer}</div> : null}
      </div>
    )
  }
  return (
    // Why the wrapper owns the fill: the row and its action are two menu items that must hover as one.
    <div
      data-current={active ? 'true' : undefined}
      data-paused={paused ? 'true' : undefined}
      className="flex flex-wrap items-center rounded-[8px] data-[current=true]:bg-accent data-[current=true]:has-[[data-current]:focus-visible]:inset-ring data-[current=true]:has-[[data-current]:focus-visible]:inset-ring-muted-foreground not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-black/8 not-data-[current=true]:has-[[data-highlighted]]:bg-black/8 dark:not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-white/14 dark:not-data-[current=true]:has-[[data-highlighted]]:bg-white/14"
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
        className={cn('min-w-0 flex-1 @max-[320px]/accounts:flex-wrap', className)}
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
        <span className="flex min-w-0 flex-1 flex-col">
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
              title={inSurface ? fullName : undefined}
              className={cn(
                'truncate text-2xs text-muted-foreground',
                inSurface && 'pointer-events-auto',
                paused && 'opacity-60'
              )}
            >
              {detail}
            </span>
          ) : null}
        </span>
        {/* Why: a disabled (current) row drops hit testing, which would hide its meters' hover reasons. */}
        {children ? (
          <div
            className={cn(
              'pointer-events-auto @container/usage flex min-h-7 @max-[320px]/accounts:w-full @max-[320px]/accounts:max-w-none shrink-0 flex-col justify-center text-xs transition-[height] duration-150 ease-out [interpolate-size:allow-keywords] motion-reduce:transition-none',
              rowLayout === 'multi-account' ? 'w-[54%] max-w-58' : 'w-1/2 max-w-48',
              paused && 'opacity-60'
            )}
          >
            {children}
          </div>
        ) : null}
      </DropdownMenuItem>
      {action ? <div className="shrink-0">{action}</div> : null}
      {footer ? <div className="basis-full pr-2.5 pb-1.5 pl-[34px]">{footer}</div> : null}
    </div>
  )
}
