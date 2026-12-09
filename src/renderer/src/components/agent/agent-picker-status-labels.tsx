// Orca Cloud's per-agent status ("Not set up") for the agent picker's rail and menu rows. A context,
// so the picker passes it through without a prop on each upstream layer; none means every agent is ready.
import { createContext, useContext } from 'react'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'

type StatusLabels = ReadonlyMap<AgentPickerEntry['agent'], string>

const AgentPickerStatusLabelsContext = createContext<StatusLabels | undefined>(undefined)

export const AgentPickerStatusLabels = AgentPickerStatusLabelsContext.Provider

export function useAgentPickerStatusLabels(): StatusLabels | undefined {
  return useContext(AgentPickerStatusLabelsContext)
}

/** A rail agent's icon, with a dot when Orca Cloud gives it a status. */
export function AgentRailIcon({
  agent,
  status
}: {
  agent: AgentPickerEntry['agent']
  status: string | undefined
}): React.JSX.Element {
  return (
    <span className="relative">
      <AgentVariantIcon agent={agent} size={18} />
      {status ? (
        <span className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-muted-foreground" />
      ) : null}
    </span>
  )
}
