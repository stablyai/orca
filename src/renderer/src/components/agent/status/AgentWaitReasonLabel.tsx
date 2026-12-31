import type React from 'react'
import { cn } from '@/lib/class-names'

type AgentWaitReasonLabelProps = {
  reason: string
  highlighted?: boolean
  className?: string
}

export function AgentWaitReasonLabel({
  reason,
  highlighted = false,
  className
}: AgentWaitReasonLabelProps): React.JSX.Element {
  return (
    <span
      data-agent-wait-reason={reason}
      title={reason}
      className={cn(
        'inline-flex h-4 min-w-0 max-w-full items-center rounded-[5px] px-1.5 text-3xs leading-none font-normal',
        highlighted ? 'bg-background/50 text-foreground/80' : 'bg-muted/70 text-muted-foreground',
        className
      )}
    >
      <span className="min-w-0 truncate">{reason}</span>
    </span>
  )
}
