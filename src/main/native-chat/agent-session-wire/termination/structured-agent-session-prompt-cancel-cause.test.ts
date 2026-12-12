import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalLifecycleMutationInput } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { planStructuredAgentSessionDeadGeneration } from './structured-agent-session-dead-generation-settlement'
import { planStaleStructuredAgentSessionState } from './structured-agent-session-stale-state-settlement'

const card: AgentJournalRenderItem = {
  itemId: 'question:1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'question',
    question: 'Which branch?',
    options: [{ id: 'main', label: 'main' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

const journal = {
  snapshot: () => ({ items: [card] }),
  statusRead: () => ({ items: [card], submissions: [] }),
  inputOrder: { recoverableSubmissions: () => [] },
  itemFence: () => 1,
  itemBody: () => null,
  cursor: () => ({ epoch: 'e', sequence: 1 }),
  lastProviderActivityAt: () => undefined,
  stopMarks: { latest: () => null, personStopDecides: () => false }
}

const resolutions = (mutations: readonly JournalLifecycleMutationInput[]) =>
  mutations.flatMap((mutation) =>
    mutation.kind === 'item' &&
    (mutation.body.kind === 'question' || mutation.body.kind === 'approval')
      ? [mutation.body.resolution]
      : []
  )

it('records that the agent ended for a card its exit left unanswered', () => {
  const { mutations } = planStructuredAgentSessionDeadGeneration({
    journal,
    sessionId: 's',
    fence: 1,
    settlementId: 'exit',
    verdict: { state: 'interrupted' },
    pendingSubmissionReason: 'exited',
    showUnexpectedExitOutcome: false
  })
  expect(resolutions(mutations)).toMatchObject([{ state: 'cancelled', cancelCause: 'agentEnded' }])
})

it("records a relaunch's sweep of a card the previous run left unanswered", () => {
  const { mutations } = planStaleStructuredAgentSessionState({
    journal,
    sessionId: 's',
    fence: 2,
    acquisitionGeneration: null,
    deathEvidence: null
  })
  expect(resolutions(mutations)).toMatchObject([{ state: 'cancelled', cancelCause: 'restarted' }])
})
