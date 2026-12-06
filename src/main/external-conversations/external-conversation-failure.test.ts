import { expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  readAgentSessionFailureFact
} from '../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '../../shared/agent-session/journal/agent-session-journal-types'
import { connectorFailure, rejectedSendVerdict } from './external-conversation-failure'

const rejectionOf = (send: AgentJournalSubmission) => ({
  failure: connectorFailure(readAgentSessionFailureFact(send.rejection), 'antigravity')
})

const keptRejected = (kind: 'providerStartFailed') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the verdict reads only the kept card and rejection
  ({
    clientMessageId: 'd1',
    dispatchState: 'rejected',
    keptAsQueuedMessageId: 'd1',
    rejection: agentSessionFailureFact(kind, {
      selection: { which: 'model', model: 'Gemini 4 Neon (High)' }
    })
  }) as unknown as AgentJournalSubmission

// The paused-send exception (journal-domain-kept-rejected-send.test) is keyed on its kind only.
it('still leaves a failed start’s kept card owed to its own run', () => {
  expect(rejectedSendVerdict(keptRejected('providerStartFailed'), rejectionOf)).toBeNull()
})
