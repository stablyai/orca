import type {
  AgentPickerEntry,
  AgentPickerModel
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

/**
 * A search result applied over a staged pick: the result's model and level win, and a staged
 * level the result's model doesn't offer is dropped rather than carried to it.
 */
export function mergeStagedSearchPick(
  staged: Readonly<Record<string, string>> | undefined,
  picked: Readonly<Record<string, string>>,
  entry: AgentPickerEntry,
  result: AgentPickerModel
): Record<string, string> {
  // Its chat levels: a result read for another surface leaves out chat-only ones.
  const model = agentPickerModels(entry, 'chat').find((m) => m.id === result.id) ?? result
  const merged = { ...staged, ...picked }
  // Chat-only levels (Claude's Ultracode) count: the switch lands in a chat.
  const offered = [...model.efforts, ...(model.chatEfforts ?? [])]
  if (
    !picked.effort &&
    merged.effort &&
    !offered.some((effort) => effort.value === merged.effort)
  ) {
    delete merged.effort
  }
  return merged
}

/** A live agent's search result, written in place: its model now, its level once that model offers it. */
export function applyLiveSearchPick(
  picked: Readonly<Record<string, string>>,
  model: SessionOptionDescriptor,
  options: readonly SessionOptionDescriptor[],
  setLiveOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void,
  /** A model write still on its way: the shown model is optimistic, its levels not yet reported. */
  modelPending: boolean,
  deferEffort?: (model: string | null, effort?: string, written?: boolean) => void
): boolean {
  const shown = model.fallbackModel ?? model.kind.currentValue
  // A read-only model takes no pick; the picker holds another model write while one is pending.
  if (picked.model && (!model.settable || (modelPending && picked.model !== shown))) {
    return false
  }
  const effort = options.find((option) => option.id === 'effort')
  const offered =
    effort?.kind.type === 'select' &&
    effort.kind.choices.some((choice) => choice.value === picked.effort)
  const switchesModel = modelPending || (picked.model && picked.model !== shown)
  if (picked.model) {
    setLiveOption(model, picked.model)
  }
  if (picked.effort && effort && offered && !switchesModel) {
    setLiveOption(effort, picked.effort)
  } else if (picked.effort && picked.model) {
    // The picked model's levels arrive with it; the level waits for them.
    deferEffort?.(picked.model, picked.effort, modelPending)
  }
  return true
}

/** A write to the running agent's model or level picks that agent; Speed and the rest don't. */
export function isLiveAgentPick(
  row: Pick<SessionOptionDescriptor, 'id'>,
  model: Pick<SessionOptionDescriptor, 'id'>
): boolean {
  return row.id === model.id || row.id === 'effort'
}
