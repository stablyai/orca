import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import * as DialogPrimitive from 'radix-ui/dialog'

import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from './button'
import { Collapse } from './collapse'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './collapsible'
import { useDialogLayout } from './dialog-layout-context'

/** The footer's Cancel: outline, closes the dialog, and is off while the dialog is busy. */
function DialogCancel({
  children,
  disabled,
  ...props
}: React.ComponentProps<typeof Button>): React.JSX.Element {
  const t = useTranslate()
  const { busy } = useDialogLayout()
  return (
    <DialogPrimitive.Close asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-dialog-cancel=""
        disabled={busy || disabled}
        {...props}
      >
        {children ?? t('components.ui.dialog.cancel', 'Cancel')}
      </Button>
    </DialogPrimitive.Close>
  )
}

/** One red line above the footer, never a box; `onRetry` adds "Try again". */
function DialogError({
  children,
  onRetry,
  retryLabel,
  className,
  ...props
}: React.ComponentProps<'p'> & { onRetry?: () => void; retryLabel?: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      role="alert"
      className={cn(
        'flex flex-wrap items-baseline gap-x-2 text-[13px] break-words text-destructive',
        className
      )}
      {...props}
    >
      <span className="min-w-0">{children}</span>
      {onRetry ? (
        <button
          type="button"
          className="rounded-sm font-medium underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={onRetry}
        >
          {retryLabel ?? t('components.ui.dialog.tryAgain', 'Try again')}
        </button>
      ) : null}
    </p>
  )
}

/** One amber line that keeps a warning's meaning without a box or icon. */
function DialogWarning({ className, ...props }: React.ComponentProps<'p'>): React.JSX.Element {
  return (
    <p
      data-slot="dialog-warning"
      className={cn('text-[13px] leading-normal text-status-warning-text', className)}
      {...props}
    />
  )
}

/** A collapsed "Details" / "Show changes" section. */
function DialogDisclosure({
  label,
  children,
  defaultOpen = false,
  variant = 'boxed',
  status,
  open: controlledOpen,
  onOpenChange
}: {
  label: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  /** `code`: a scrolling monospace list (changed files, diagnostics). `plain`: form fields, no box. */
  variant?: 'boxed' | 'code' | 'plain'
  /** A one-line status toggle with a trailing chevron and an animated details panel. */
  status?: 'muted' | 'warning'
  /** Controlled open state, for callers that must keep the section open while its content changes. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen
  const contentId = React.useId()
  const chevronIcon = (
    <ChevronRight
      aria-hidden="true"
      className={cn(
        'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
        status && '-translate-y-[1px]',
        open && 'rotate-90'
      )}
    />
  )
  return (
    <Collapsible
      className="flex min-w-0 flex-col"
      open={open}
      onOpenChange={(next) => {
        setUncontrolledOpen(next)
        onOpenChange?.(next)
      }}
    >
      <CollapsibleTrigger
        aria-controls={contentId}
        className={cn(
          'flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
          status && 'h-5 max-w-full min-w-0 gap-1.5 leading-5',
          status === 'warning' && 'text-status-warning-text hover:text-status-warning-text'
        )}
      >
        {label}
        {chevronIcon}
      </CollapsibleTrigger>
      {status ? (
        <CollapsibleContent id={contentId} animation="height">
          <div className="pt-2">
            <div
              className={cn(
                'min-w-0',
                variant !== 'plain' &&
                  'rounded-lg border border-input bg-muted/25 px-3 py-2 text-[11px] leading-normal text-muted-foreground',
                variant === 'code' &&
                  'scrollbar-sleek max-h-44 overflow-y-auto font-mono text-xs leading-[18px]'
              )}
            >
              {children}
            </div>
          </div>
        </CollapsibleContent>
      ) : (
        <Collapse open={open} keepMounted id={contentId}>
          <div className="pt-2">
            <div
              className={cn(
                'min-w-0',
                variant !== 'plain' &&
                  'rounded-lg border border-input bg-muted/25 px-3 py-2 text-[11px] leading-normal text-muted-foreground',
                variant === 'code' &&
                  'scrollbar-sleek max-h-44 overflow-y-auto font-mono text-xs leading-[18px]'
              )}
            >
              {children}
            </div>
          </div>
        </Collapse>
      )}
    </Collapsible>
  )
}

export { DialogCancel, DialogDisclosure, DialogError, DialogWarning }
