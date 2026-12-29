import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import { terminalIgnoresModel } from './agent-model-start-detail'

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
    draft.delegated?.includes('effort') ||
    terminalIgnoresModel(entry.agent)
  ) {
    return draft
  }
  const listed = entry.catalog.models.find((row) => row.id === model)
  const state = agentLaunchSetupState(entry, draft, undefined, false)
  if (
    !listed ||
    state.currentModel !== model ||
    state.argumentsView.choices.options?.effort !== undefined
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
