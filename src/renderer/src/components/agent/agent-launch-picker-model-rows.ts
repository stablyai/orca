import type { Translate } from '@/i18n/use-translate'
import { agentPickerModels } from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerChoice } from './agent-picker-search-rows'

/** Browsing another agent, its pane has no model row to pick: installed, catalog read, none listed.
 *  A failed read isn't one: its pane offers a retry instead. */
export function agentPickerLacksModelRows(entry: AgentPickerEntry): boolean {
  return (
    entry.surfaces.length > 0 &&
    entry.catalogRead !== 'pending' &&
    entry.catalogRead !== 'failed' &&
    !agentPickerModels(entry, entry.defaultSurface).some((model) => !model.hidden)
  )
}

/** For a browsed agent with no model row, a row whose pick is the agent on its defaults; the pane
 *  adds the pick itself. */
export function agentDefaultsChoice(
  entry: AgentPickerEntry,
  t: Translate
): Omit<AgentPickerChoice, 'onSelect'> | undefined {
  return agentPickerLacksModelRows(entry)
    ? {
        id: 'agent-defaults',
        label: t('agentPicker.useAgentDefaults', 'Use {{agent}} defaults', { agent: entry.label })
      }
    : undefined
}
