import { createContext } from 'react'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentSessionEffortLevels } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

// After an account switch Codex can report only the saved level while the picker still lists the model.
export function codexPickerOffersEffort(
  entry: AgentPickerEntry | undefined,
  live: readonly SessionOptionDescriptor[],
  picked: Record<string, string> | undefined,
  row: SessionOptionDescriptor
): boolean {
  if (
    entry?.agent !== 'codex' ||
    entry.catalog.origin === 'unknown' ||
    !picked?.model ||
    !picked.effort ||
    row.disabledReason ||
    !isReadOnlySessionOptionValue(row)
  ) {
    return false
  }
  const current = live.find((candidate) => candidate.id === 'model')
  if (!current?.settable || current.kind.currentValue !== picked.model || current.fallbackModel) {
    return false
  }
  const listed = entry.catalog.models.find((candidate) => candidate.id === picked.model)
  return agentSessionEffortLevels(listed)?.has(picked.effort) === true
}

export const ModelSwitchEffortContext = createContext<{ effort?: string | null } | null>(null)

export function displayedEffort(row: SessionOptionDescriptor, preview?: string | null) {
  const { kind } = row
  if (
    preview === undefined ||
    row.id !== 'effort' ||
    kind.type !== 'select' ||
    kind.currentValue === 'arguments'
  ) {
    return row
  }
  const currentValue = kind.choices.find((choice) => choice.value === preview)?.value
  return { ...row, kind: { ...kind, currentValue } }
}
