import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '#shared/agent-session/options/agent-session-option-catalog'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import { terminalIgnoresModel } from './agent-model-start-detail'

/** Whether the agent's terminal takes a level apart from the model; Cursor's is part of the model id. */
function terminalTakesEffort(agent: AgentPickerEntry['agent'], model: string): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const options =
    (catalog && findCatalogModel(catalog, model)?.options) ?? catalog?.unknownModelOptions
  const apply = options?.find(({ id }) => id === 'effort')?.apply
  return Boolean(apply?.launchArgs && !apply.composedIntoModel)
}

/** A terminal pick with the level its card shows, as chats send it: an agent given none can run its
 *  own settings' level instead, as Codex does for every model. */
export function withShownTerminalEffort(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft
): AgentPickerDraft {
  const { model } = draft.choices
  if (
    draft.surface !== 'terminal' ||
    !model ||
    entry.defaultsPending ||
    entry.catalog.origin === 'unknown' ||
    // A chat-only level such as Ultracode stays for when the pick goes back to a chat.
    draft.choices.options?.effort !== undefined ||
    draft.delegated?.includes('effort') ||
    !terminalTakesEffort(entry.agent, model) ||
    terminalIgnoresModel(entry.agent)
  ) {
    return draft
  }
  const listed = entry.catalog.models.find((row) => row.id === model)
  const state = agentLaunchSetupState(entry, draft, undefined, false)
  if (
    !listed ||
    state.currentModel !== model ||
    state.argumentsView.choices.options?.effort !== undefined ||
    state.argumentsView.context.analysis.occurrences.some(({ key }) => key === 'effort')
  ) {
    return draft
  }
  const row = state.optionRows.find(({ id }) => id === 'effort')
  if (row?.kind.type !== 'select' || !row.settable) {
    return draft
  }
  const effort = row.kind.currentValue ?? listed.defaultEffort
  return effort && row.kind.choices.some(({ value }) => value === effort)
    ? applyAgentPickerEdit(entry, draft, { kind: 'choice', patch: { options: { effort } } })
    : draft
}
