import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'

/** The agent's icon, which says its name: OpenCode and OpenCode 2 look the same. */
export function AgentPickerRowIcon({
  entry
}: {
  entry: Pick<AgentPickerEntry, 'agent' | 'label'>
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={entry.label} className="grid shrink-0 place-items-center">
          <AgentVariantIcon agent={entry.agent} size={16} className="size-4 shrink-0" />
        </span>
      </TooltipTrigger>
      {/* Away from the name beside it and the setup card. */}
      <TooltipContent side="left" sideOffset={10}>
        {entry.label}
      </TooltipContent>
    </Tooltip>
  )
}
