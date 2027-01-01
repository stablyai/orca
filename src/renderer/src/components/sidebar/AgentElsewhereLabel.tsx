import { cn } from '@/lib/class-names'

/** Beside an agent row's title, as the model chip is. */
export function AgentElsewhereLabel({
  label,
  highlighted = false
}: {
  label: string
  highlighted?: boolean
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'min-w-0 max-w-1/2 truncate text-3xs',
        highlighted ? 'text-foreground/80' : 'text-muted-foreground'
      )}
      title={label}
    >
      {label}
    </span>
  )
}
