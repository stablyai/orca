import React from 'react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { cn } from '@/lib/class-names'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'

/** A sidebar card's grey agent logo, a step stronger while its agent works, failed or needs you. */
export function AgentMarkIcon({
  agentType,
  executionHostId,
  active,
  className
}: {
  agentType: AgentType | null | undefined
  executionHostId?: string
  active: boolean
  className?: string
}): React.JSX.Element {
  return (
    <AgentTypeIcon
      agentType={agentType}
      executionHostId={executionHostId}
      size={12}
      className={cn(
        'size-3 shrink-0 grayscale contrast-125',
        active ? 'opacity-90' : 'opacity-75',
        className
      )}
    />
  )
}
