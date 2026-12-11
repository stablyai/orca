import { expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  automationResultNoteBody,
  type AutomationResultNote
} from '../../../shared/bots/bot-automation-result-note'
import { carriedAutomationResults } from './structured-agent-session-automation-results'

function submission(clientMessageId: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: `fp-${clientMessageId}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: 'user' },
    submittedAt: 100,
    resolvedAt: null
  }
}

const UNREAD_NOTE: AutomationResultNote = {
  automationId: 'auto-1',
  automationName: 'Daily check',
  botName: 'Scout',
  runId: 'run-prev',
  trigger: 'schedule',
  outcome: 'finished',
  result: 'All green.',
  at: 50
}

it('skips unread automation-result notes on automation runs and leaves them for the next owner message', async () => {
  const automationResultNotes = vi.fn(async () => ({
    sessionId: 'home',
    cursor: { epoch: 'epoch-1', sequence: 1 },
    items: [
      {
        itemId: 'item-1',
        revision: 1,
        sequence: 1,
        observedAt: 50,
        body: automationResultNoteBody(UNREAD_NOTE)
      }
    ],
    submissions: []
  }))
  const journal = {
    appendItem: vi.fn(),
    reads: { automationResultNotes }
  }

  const byOrigin: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    origin: 'automation-run',
    blocks: [{ type: 'text', text: 'run scheduled check' }]
  }
  const byMetadata: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    automationRun: {
      runId: 'run-2',
      automation: {
        id: 'auto-2',
        name: 'Check',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: 'FREQ=DAILY',
        workspaceId: 'scout'
      },
      trigger: 'scheduled',
      instructionsLength: 5
    },
    blocks: [{ type: 'text', text: 'run scheduled check' }]
  }

  expect(
    await carriedAutomationResults(
      journal,
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('auto-msg-1'),
      byOrigin
    )
  ).toEqual([])
  expect(
    await carriedAutomationResults(
      journal,
      AGENT_JOURNAL_THREAD_SCOPE,
      submission('auto-msg-2'),
      byMetadata
    )
  ).toEqual([])
  expect(automationResultNotes).not.toHaveBeenCalled()

  const ownerMessage: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'morning' }]
  }
  const carried = await carriedAutomationResults(
    journal,
    AGENT_JOURNAL_THREAD_SCOPE,
    submission('owner-msg-1'),
    ownerMessage
  )
  expect(carried).toEqual([UNREAD_NOTE])
  expect(automationResultNotes).toHaveBeenCalledTimes(1)
})
