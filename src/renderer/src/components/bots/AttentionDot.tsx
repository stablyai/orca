import { cn } from '@/lib/class-names'

/** The small yellow dot that marks something waiting on the owner; never a tinted row. */
export function AttentionDot({ className }: { className?: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn('size-1.5 shrink-0 rounded-full bg-status-warning', className)}
    />
  )
}
