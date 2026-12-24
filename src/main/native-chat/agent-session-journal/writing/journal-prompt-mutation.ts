import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

export type PendingPromptBody = Extract<AgentJournalItemBody, { kind: 'approval' | 'question' }>
export type PendingPromptValidation =
  | { ok: true; item: AgentJournalRenderItem; prompt: PendingPromptBody }
  | { ok: false; refusal: AgentSessionWireRefusal }

function promptGone(message: string): PendingPromptValidation {
  return {
    ok: false,
    refusal: refuse('agent_session_operation_invalid', { reason: 'promptGone' }, message)
  }
}

export function validateJournalPendingPrompt(
  item: AgentJournalRenderItem | undefined,
  sessionId: string,
  input: {
    itemId: string
    expectedRevision: number
    kind?: 'approval' | 'question'
  }
): PendingPromptValidation {
  if (!item) {
    return promptGone(`No item ${input.itemId} in session ${sessionId}.`)
  }
  const prompt = item.body.kind === 'approval' || item.body.kind === 'question' ? item.body : null
  if (!prompt || (input.kind !== undefined && prompt.kind !== input.kind)) {
    return promptGone(
      `Item ${input.itemId} is not a pending${input.kind ? ` ${input.kind}` : ' prompt'}.`
    )
  }
  if (item.revision !== input.expectedRevision) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_item_revision_stale',
        { reason: 'promptMoved', currentRevision: item.revision, resolution: prompt.resolution },
        `Item ${input.itemId} has moved on.`
      )
    }
  }
  if (prompt.resolution.state !== 'pending') {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_already_resolved',
        {
          reason: 'promptAlreadyResolved',
          currentRevision: item.revision,
          resolution: prompt.resolution
        },
        `Item ${input.itemId} was already ${prompt.resolution.state}.`
      )
    }
  }
  return { ok: true, item, prompt }
}
