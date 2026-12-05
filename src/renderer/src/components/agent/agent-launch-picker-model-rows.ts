import { agentPickerModels } from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Browsing another agent, its pane has no model row to pick: installed, catalog read, none listed. */
export function agentPickerLacksModelRows(entry: AgentPickerEntry): boolean {
  return (
    entry.surfaces.length > 0 &&
    entry.catalogRead !== 'pending' &&
    !agentPickerModels(entry, entry.defaultSurface).some((model) => !model.hidden)
  )
}
