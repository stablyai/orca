import { cn } from '@/lib/class-names'

/** A subagent's role or model chip beside its name. */
export function NativeChatSubagentChip({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'min-w-0 shrink truncate rounded-full border border-border px-1.5 font-sans text-3xs text-chat-foreground-faint',
        className
      )}
    >
      {children}
    </span>
  )
}
