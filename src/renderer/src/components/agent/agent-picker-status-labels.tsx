// Orca Cloud's per-agent status ("Not set up") for the agent picker's rail and menu rows. A context,
// so the picker passes it through without a prop on each upstream layer; none means every agent is ready.
import { createContext, useContext } from 'react'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

type StatusLabels = ReadonlyMap<AgentPickerEntry['agent'], string>

const AgentPickerStatusLabelsContext = createContext<StatusLabels | undefined>(undefined)

export const AgentPickerStatusLabels = AgentPickerStatusLabelsContext.Provider

export function useAgentPickerStatusLabels(): StatusLabels | undefined {
  return useContext(AgentPickerStatusLabelsContext)
}
