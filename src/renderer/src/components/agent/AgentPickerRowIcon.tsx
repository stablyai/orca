import { useState } from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'

/** The agent's icon, which says its name: OpenCode and OpenCode 2 look the same. */
export function AgentPickerRowIcon({
  entry
}: {
  entry: Pick<AgentPickerEntry, 'agent' | 'label'>
}): React.JSX.Element {
  // Hundreds of rows list one each, and a tooltip costs more than the rest of its row.
  const [hovered, setHovered] = useState(false)
  const icon = (
    <span
      role="img"
      aria-label={entry.label}
      className="grid shrink-0 place-items-center"
      onPointerEnter={() => setHovered(true)}
    >
      <AgentVariantIcon agent={entry.agent} size={16} className="size-4 shrink-0" />
    </span>
  )
  return hovered ? (
    <Tooltip>
      <TooltipTrigger asChild>{icon}</TooltipTrigger>
      {/* Away from the name beside it and the setup card. */}
      <TooltipContent side="left" sideOffset={10}>
        {entry.label}
      </TooltipContent>
    </Tooltip>
  ) : (
    icon
  )
}
