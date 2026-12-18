import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE,
  restartContinuationMessage
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { crashCutResumeMarker } from './structured-agent-session-crash-cut-marker'
import {
  NOW,
  SESSION,
  claudeRecord,
  record,
  turnItem
} from './testing/structured-agent-session-restart-resume.test-fixture'

const turn = { ...turnItem('turn-1', 'interrupted'), recoveredAt: NOW }

function question(state: 'cancelled' | 'resolved'): AgentJournalRenderItem {
  return {
    itemId: 'question:1',
    revision: 2,
    body: {
      kind: 'question',
      question: 'Which option?',
      options: [{ id: 'a', label: 'A' }],
      resolution: { state, selectedOptionId: null, resolvedBy: null, resolvedAt: NOW }
    },
    turnScope: { kind: 'turn', turnItemId: turn.itemId },
    sequence: 2,
    observedAt: NOW,
    ...(state === 'cancelled' ? { recoveredAt: NOW } : {})
  }
}

function continuationAfterCrash(
  provider: 'claude' | 'codex',
  ...prompts: AgentJournalRenderItem[]
): string | null {
  const offer = crashCutResumeMarker({
    sessionId: SESSION,
    cut: {
      cursor: { epoch: 'epoch-1', sequence: prompts.length + 1 },
      turn,
      movedOn: false,
      recovered: [turn, ...prompts]
    },
    record: provider === 'claude' ? claudeRecord(null) : record(),
    crashedRuntime: 'last-run',
    settledSince: 0
  })
  return offer ? restartContinuationMessage(offer) : null
}

it('tells Claude a question the crash cut was unanswered, not declined', () => {
  expect(continuationAfterCrash('claude', question('cancelled'))).toContain(
    'Treat the question as unanswered'
  )
})

it('keeps the plain continuation for Codex and for questions answered before the crash', () => {
  expect(continuationAfterCrash('codex', question('cancelled'))).toBe(
    AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
  )
  expect(continuationAfterCrash('claude', question('resolved'))).toBe(
    AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
  )
})

it('keeps the Claude question guidance after four cancelled approvals fill the display list', () => {
  const asked = question('cancelled')
  const approvals = Array.from({ length: 4 }, (_, index): AgentJournalRenderItem => ({
    itemId: `approval:${index}`,
    revision: 2,
    body: {
      kind: 'approval',
      title: 'Approve action?',
      detail: null,
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'cancelled', selectedOptionId: null, resolvedBy: null, resolvedAt: NOW }
    },
    turnScope: { kind: 'turn', turnItemId: turn.itemId },
    sequence: index + 2,
    observedAt: NOW,
    recoveredAt: NOW
  }))
  expect(continuationAfterCrash('claude', ...approvals, { ...asked, sequence: 6 })).toContain(
    'Treat the question as unanswered'
  )
})
