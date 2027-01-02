import { X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'

/** Shared circular corner dismiss button for toasts and corner notification cards. */
export function NoticeCloseButton({
  label,
  disabled,
  onClick,
  className
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  className?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-close-button
      aria-label={label}
      disabled={disabled}
      {...keepPaneFocusPressProps}
      onClick={onClick}
      className={cn(
        'absolute -top-2.5 -right-2.5 z-10 grid size-6 cursor-pointer place-items-center rounded-full border border-[var(--notice-border)] bg-[var(--notice-surface)] text-[var(--notice-description)] transition-colors hover:bg-[var(--notice-accent)] hover:text-[var(--notice-accent-foreground)] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        className
      )}
    >
      <X className="size-3" aria-hidden="true" />
    </button>
  )
}
