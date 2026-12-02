import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import { agentSessionRewindTargetIds } from './agent-session-rewind-targets'

const item = (itemId: string, sequence: number, role: 'user' | 'assistant' = 'user') =>
  ({
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role, blocks: [{ type: 'text', text: itemId }] }
  }) satisfies AgentJournalRenderItem
// Accepted sends keep Orca's own key; only Claude/Codex keys carry a provider item id.
const sent = (clientMessageId: string): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: clientMessageId,
  dispatchState: 'accepted',
  providerItemId: agentJournalSubmissionKey(clientMessageId),
  reason: null,
  submittedAt: 1,
  resolvedAt: 2
})

it('offers sent prompts by their text only when the host cuts at the prompt (Pi)', () => {
  const state = {
    items: [
      item(agentJournalSubmissionKey('one'), 10),
      item('reply', 11, 'assistant'),
      item(agentJournalSubmissionKey('two'), 12)
    ],
    submissions: [sent('one'), sent('two')]
  }
  expect([...agentSessionRewindTargetIds({ ...state, support: { supported: true } }, 0)]).toEqual(
    []
  )
  expect([
    ...agentSessionRewindTargetIds(
      { ...state, support: { supported: true, cutsAtPrompt: true } },
      0
    )
  ]).toEqual([agentJournalSubmissionKey('one'), agentJournalSubmissionKey('two')])
})
