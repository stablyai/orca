import { Check } from 'lucide-react'
import React, { useRef, useState } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { PausedAccountBadge } from '../../settings/accounts/paused-account-badge'
import { ResumeAccountItem } from './ResumeAccountItem'

export function AccountSwitchRowItem({
  label,
  detail,
  active,
  paused = false,
  onResume,
  children,
  action,
  className,
  disabled,
  onSelect,
  onFocus,
  onBlur,
  onKeyDown,
  onPointerMove,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuItem>, 'children'> & {
  label: string
  /** Secondary line, e.g. workspace or the ID that tells same-email accounts apart. */
  detail?: string | null
  active: boolean
  paused?: boolean
  /** Turns the paused badge into a button that resumes automatic switching. */
  onResume?: () => Promise<void>
  /** Usage shown in the fixed-width right column so rows line up. */
  children?: React.ReactNode
  /** Rendered beside the item, not inside it, so its own menu item stays separately focusable. */
  action?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [keyboardFocused, setKeyboardFocused] = useState(false)
  const resumeRef = useRef<HTMLButtonElement>(null)
  const canResume = paused && onResume !== undefined
  // Why: arrow keys skip a disabled row, so it stays focusable to Radix and hands focus to its resume button.
  const resumeOnly = canResume && disabled === true
  return (
    // Why the wrapper owns the fill: the row and its action are two menu items that must hover as one.
    <div
      data-current={active ? 'true' : undefined}
      data-paused={paused ? 'true' : undefined}
      className="relative flex items-center rounded-[8px] [anchor-scope:--paused-account] data-[current=true]:bg-accent not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-black/8 not-data-[current=true]:has-[[data-highlighted]]:bg-black/8 dark:not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-white/14 dark:not-data-[current=true]:has-[[data-highlighted]]:bg-white/14"
    >
      <DropdownMenuItem
        title={detail ? `${label}\n${detail}` : label}
        {...props}
        // Why no text: type-to-find must not land on a button that changes a setting.
        {...(resumeOnly
          ? { 'aria-disabled': true, 'data-disabled': '', textValue: '' }
          : { disabled })}
        onSelect={resumeOnly ? (event) => event.preventDefault() : onSelect}
        onPointerMove={(event) => {
          onPointerMove?.(event)
          // Why: the usage meter still takes the pointer, and hovering it must not focus the resume button.
          if (resumeOnly) {
            event.preventDefault()
          }
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          // Why: a key held on resume lands here once the button goes, and must not switch accounts.
          if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
          } else if (canResume && event.key === 'ArrowDown') {
            event.preventDefault()
            resumeRef.current?.focus()
          }
        }}
        onFocus={(event) => {
          onFocus?.(event)
          if (resumeOnly) {
            resumeRef.current?.focus()
          } else if (paused) {
            setKeyboardFocused(isKeyboardOrVirtualFocus())
          }
        }}
        onBlur={(event) => {
          onBlur?.(event)
          setKeyboardFocused(false)
        }}
        aria-current={active ? 'true' : undefined}
        data-current={active ? 'true' : undefined}
        variant="account-row"
        className={cn('min-w-0 flex-1', className)}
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
            <span className={cn('min-w-0 truncate', paused && 'opacity-60')}>{label}</span>
            {paused ? (
              <span className="flex shrink-0 [anchor-name:--paused-account]">
                <PausedAccountBadge keyboardOpen={keyboardFocused} />
              </span>
            ) : null}
          </span>
          {detail ? (
            <span className={cn('truncate text-2xs text-muted-foreground', paused && 'opacity-60')}>
              {detail}
            </span>
          ) : null}
        </span>
        {/* Why: a disabled (current) row drops hit testing, which would hide its meters' hover reasons. */}
        {children ? (
          <div
            className={cn(
              'pointer-events-auto @container/usage w-1/2 max-w-48 shrink-0 text-xs',
              paused && 'opacity-60'
            )}
          >
            {children}
          </div>
        ) : null}
      </DropdownMenuItem>
      {canResume ? (
        <ResumeAccountItem ref={resumeRef} accountLabel={label} onResume={onResume} />
      ) : null}
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}
