import { agentPickerCatalogAuthoritative } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentSessionEffortLevels } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

// After a switch the chat can report only the saved level while the picker still lists the model.
export function pickerConfirmsOption(
  entry: AgentPickerEntry | undefined,
  live: readonly SessionOptionDescriptor[],
  picked: Record<string, string> | undefined,
  row: SessionOptionDescriptor,
  modelPicked: boolean
): boolean {
  if (!entry || entry.catalog.origin === 'unknown' || !picked?.model || row.disabledReason) {
    return false
  }
  const listed = entry.catalog.models.find((candidate) => candidate.id === picked.model)
  if (entry.agent === 'antigravity') {
    if (
      !listed ||
      listed.runningOnly ||
      entry.catalog.unavailable ||
      !agentPickerCatalogAuthoritative(entry)
    ) {
      return false
    }
    // Agy's separate model list can arrive while the session still says Auto.
    if (row.id === 'model') {
      return modelPicked && row.kind.type === 'select' && row.kind.placeholder === 'Auto'
    }
  } else if (entry.agent !== 'codex') {
    return false
  }
  if (!picked.effort || !isReadOnlySessionOptionValue(row)) {
    return false
  }
  const current = live.find((candidate) => candidate.id === 'model')
  if (!current?.settable || current.kind.currentValue !== picked.model || current.fallbackModel) {
    return false
  }
  return agentSessionEffortLevels(listed)?.has(picked.effort) === true
}
