import { shallow } from '@/store/shallow'
import { sameSourceControlSetupSelection } from '../../lib/source-control/ai/source-control-agent-launch-picker'
import type { AgentPickerDraft } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerRetainedSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-authority'

/** Whether a retained setup still derives from the form's current draft for its agent. */
export function sameAgentPickerSetupSource(before?: AgentPickerDraft, after?: AgentPickerDraft) {
  if (before === after) {
    return true
  }
  if (!before || !after || before.agent !== after.agent) {
    return false
  }
  const a = before.recipeEdits?.selection
  const b = after.recipeEdits?.selection
  if (a && b) {
    return sameSourceControlSetupSelection(
      { ...a, current: { ...a.current, surface: b.current.surface } },
      b
    )
  }
  return (
    !a &&
    !b &&
    before.arguments === after.arguments &&
    before.choices.model === after.choices.model &&
    before.choices.permissionMode === after.choices.permissionMode &&
    shallow(before.choices.options, after.choices.options) &&
    shallow(before.delegated, after.delegated)
  )
}

/** Syncs delegated options (e.g. effort after a model switch) once the host updates for that model, and updates `record.source`. */
export function syncAgentPickerSetup(
  record: AgentPickerRetainedSetup,
  initial: AgentPickerDraft | undefined
): boolean {
  const { draft, source } = record
  record.source = initial
  const initialOptions = initial?.choices.options
  if (
    sameAgentPickerSetupSource(source, initial) ||
    !initial ||
    initial.agent !== draft.agent ||
    initial.choices.model === undefined ||
    initial.choices.model !== draft.choices.model ||
    !initialOptions ||
    !draft.delegated?.length
  ) {
    return false
  }
  const syncedKeys = draft.delegated.filter((key) => initialOptions[key] !== undefined)
  if (syncedKeys.length === 0) {
    return false
  }
  const nextOptions = { ...draft.choices.options }
  for (const key of syncedKeys) {
    nextOptions[key] = initialOptions[key]
  }
  const synced = new Set(syncedKeys)
  record.draft = {
    ...draft,
    choices: { ...draft.choices, options: nextOptions },
    delegated: draft.delegated.filter((key) => !synced.has(key))
  }
  return true
}
