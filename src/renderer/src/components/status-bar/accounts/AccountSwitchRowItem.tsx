import { Check } from 'lucide-react'
import React, { useRef } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ResumeAccountItem } from './ResumeAccountItem'

// The row brightens while its resume button is in use, as the button itself has no outline.
const PAUSED_DIM_CLASS =
  'opacity-60 group-has-[[data-resume-account]:is(:hover,:focus)]/account:opacity-100'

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
  onClick,
  onFocus,
  onKeyDown,
  onPointerMove,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuItem>, 'children'> & {
  label: string
  /** Secondary line, e.g. workspace or the ID that tells same-email accounts apart. */
  detail?: string | null
  active: boolean
  paused?: boolean
  /** Adds a button after "Paused" that resumes automatic switching. */
  onResume?: () => Promise<void>
  /** Usage shown in the fixed-width right column so rows line up. */
  children?: React.ReactNode
  /** Rendered beside the item, not inside it, so its own menu item stays separately focusable. */
  action?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const resumeRef = useRef<HTMLButtonElement>(null)
  const canResume = paused && onResume !== undefined
  // Why: arrow keys skip a disabled row, so it stays focusable to Radix and hands focus to its resume button.
  const resumeOnly = canResume && disabled === true
  return (
    // Why the wrapper owns the fill: the row and its action are two menu items that must hover as one.
    <div
      data-current={active ? 'true' : undefined}
      data-paused={paused ? 'true' : undefined}
      className="group/account relative flex items-center rounded-[8px] [anchor-scope:--resume-account] data-[current=true]:has-[[data-resume-account]:is(:hover,:focus)]:bg-[color-mix(in_srgb,var(--accent),var(--foreground)_10%)] data-[current=true]:bg-accent not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-black/8 not-data-[current=true]:has-[[data-highlighted]]:bg-black/8 dark:not-data-[current=true]:hover:has-[[role=menuitem]:not([data-disabled])]:bg-white/14 dark:not-data-[current=true]:has-[[data-highlighted]]:bg-white/14"
    >
      <DropdownMenuItem
        title={detail ? `${label}\n${detail}` : label}
        {...props}
        // Why no text: type-to-find must not land on a button that changes a setting.
        {...(resumeOnly
          ? { 'aria-disabled': true, 'data-disabled': '', textValue: '' }
          : { disabled })}
        onSelect={resumeOnly ? (event) => event.preventDefault() : onSelect}
        onClick={(event) => {
          onClick?.(event)
          // Why: a double click on resume ends here once the button goes, and must not switch accounts.
          if (event.detail > 1) {
            event.preventDefault()
          }
        }}
        onPointerMove={(event) => {
          onPointerMove?.(event)
          // Why: the usage meter still takes the pointer, and hovering it must not focus the resume button.
          if (resumeOnly) {
            event.preventDefault()
          }
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          // Why: a key held on resume can repeat here, and must not switch accounts.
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
            // Why: Radix would mark this row highlighted after focus has already left it.
            event.preventDefault()
            resumeRef.current?.focus()
          }
        }}
        aria-current={active ? 'true' : undefined}
        data-current={active ? 'true' : undefined}
        variant="account-row"
        className={cn('min-w-0 flex-1', className)}
      >
        <span className={cn('flex w-4 shrink-0 justify-center', paused && PAUSED_DIM_CLASS)}>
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
          <span className={cn('truncate', paused && PAUSED_DIM_CLASS)}>{label}</span>
          {detail || paused ? (
            <span className="flex min-w-0 items-center text-2xs text-muted-foreground">
              {detail ? (
                <span className={cn('truncate', paused && PAUSED_DIM_CLASS)}>{detail}</span>
              ) : null}
              {paused ? (
                <span className="shrink-0 font-medium text-foreground/85">
                  {detail ? <span className="mx-1">·</span> : null}
                  {t('accounts.pause.badge', 'Paused')}
                </span>
              ) : null}
              {canResume ? (
                <span className="h-4 w-6 shrink-0 [anchor-name:--resume-account]" />
              ) : null}
            </span>
          ) : null}
        </span>
        {/* Why: a disabled (current) row drops hit testing, which would hide its meters' hover reasons. */}
        {children ? (
          <div
            className={cn(
              'pointer-events-auto @container/usage w-1/2 max-w-48 shrink-0 text-xs',
              paused && PAUSED_DIM_CLASS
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
