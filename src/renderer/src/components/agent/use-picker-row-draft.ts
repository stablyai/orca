import { useMemo } from 'react'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { ownDraft } from './agent-model-own-draft'

/** The setup a listed row would start with; `patch` is the row's own choices as JSON. */
export function usePickerRowDraft(
  entry: AgentPickerEntry | undefined,
  patch: string | undefined,
  value: AgentPickerDraft | undefined,
  draftScope: AgentPickerDraftOwner
): AgentPickerDraft | undefined {
  return useMemo(() => {
    if (!entry) {
      return undefined
    }
    const base = ownDraft(entry, value, draftScope)
    return patch
      ? applyAgentPickerEdit(entry, base, { kind: 'choice', patch: JSON.parse(patch) })
      : base
  }, [entry, patch, value, draftScope])
}
