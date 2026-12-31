import { useMemo } from 'react'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { ownDraft } from './agent-model-own-draft'

/** The setup a row starts with: its own choices over the agent's, or none at all for `null`. */
export function agentPickerRowDraft(
  entry: AgentPickerEntry,
  patch: AgentDedicatedChoices | null | undefined,
  value: AgentPickerDraft | undefined,
  draftScope: AgentPickerDraftOwner
): AgentPickerDraft {
  return patch === null
    ? agentPickerDraft(entry, ownDraft(entry, value, draftScope).surface)
    : ownDraft(entry, value, draftScope, patch)
}

/** `patch` is the row's own choices as JSON, which keeps the result while nothing changes. */
export function usePickerRowDraft(
  entry: AgentPickerEntry | undefined,
  patch: string | undefined,
  value: AgentPickerDraft | undefined,
  draftScope: AgentPickerDraftOwner
): AgentPickerDraft | undefined {
  return useMemo(
    () =>
      entry &&
      agentPickerRowDraft(
        entry,
        patch === undefined ? undefined : JSON.parse(patch),
        value,
        draftScope
      ),
    [entry, patch, value, draftScope]
  )
}
