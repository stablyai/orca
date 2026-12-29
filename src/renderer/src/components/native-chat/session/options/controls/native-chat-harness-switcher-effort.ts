import { agentPickerCatalogAuthoritative } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentSessionEffortLevels } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

// A fresh Pi process may discover levels the running chat cannot use yet.
export function withPiSessionEfforts(
  entry: AgentPickerEntry,
  model: SessionOptionDescriptor | undefined,
  effort: SessionOptionDescriptor | undefined
): AgentPickerEntry {
  if (entry.catalog.origin === 'unknown' || model?.kind.type !== 'select') {
    return entry
  }
  const id = model.fallbackModel ?? model.kind.currentValue
  const listed = entry.catalog.models.find((row) => row.id === id)
  if (!listed) {
    return entry
  }
  // With no writable levels the shared picker still shows the current value read-only.
  const available = effort?.settable && effort.kind.type === 'select' ? effort.kind.choices : []
  const shared = listed.efforts.filter(({ value }) =>
    available.some((choice) => choice.value === value)
  )
  // Don't clamp a reported level to a different stop when the lists disagree.
  const current =
    effort?.kind.type === 'select' && effort.valueSource !== 'unknown'
      ? effort.kind.currentValue
      : undefined
  const efforts =
    current && (shared.length === 1 || !shared.some(({ value }) => value === current)) ? [] : shared
  if (efforts.length === listed.efforts.length) {
    return entry
  }
  const defaultEffort = efforts.find(({ value }) => value === listed.defaultEffort)?.value
  const models = entry.catalog.models.map((row) =>
    row === listed ? { ...row, efforts, defaultEffort } : row
  )
  return { ...entry, catalog: { ...entry.catalog, models } }
}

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
