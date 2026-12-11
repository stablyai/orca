import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AgentJournalItemBodySchema } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type {
  AgentJournalItemBody,
  AgentJournalQuestionItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { providerTimelineSettlement } from '../../agent-session-timeline/provider-timeline-settlement'
import type { JournalTimelineView } from '../writing/journal-timeline-view'
import { terminalAgentJournalBody } from './journal-terminal-settlement'

const pendingQuestion: AgentJournalQuestionItem = {
  kind: 'question',
  question: 'Which branch?',
  options: [{ id: 'main', label: 'main' }],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}

function cancelCauseOf(body: AgentJournalItemBody | null | undefined): unknown {
  return body?.kind === 'question' ? body.resolution.cancelCause : undefined
}

describe('cancel cause on settled prompts', () => {
  it('records why an unanswered prompt was cancelled, and the journal schema keeps it', () => {
    const settled = terminalAgentJournalBody(pendingQuestion, null, 'restarted')

    expect(settled).toMatchObject({ resolution: { state: 'cancelled', selectedOptionId: null } })
    expect(cancelCauseOf(settled)).toBe('restarted')
    expect(cancelCauseOf(AgentJournalItemBodySchema.parse(settled) as AgentJournalItemBody)).toBe(
      'restarted'
    )
  })

  it('leaves answered prompts alone', () => {
    const answered: AgentJournalQuestionItem = {
      ...pendingQuestion,
      resolution: { state: 'resolved', selectedOptionId: 'main', resolvedBy: 'c', resolvedAt: 1 }
    }
    expect(terminalAgentJournalBody(answered, null, 'agentEnded')).toBeNull()
  })

  it('names a turn end and a session end apart in provider timeline settlement', () => {
    const identity = {
      provider: 'legacy',
      agent: 'opencode',
      sessionId: 's',
      recordId: 'q1'
    } as const
    const item: AgentJournalRenderItem = {
      itemId: agentJournalItemKey(identity),
      revision: 1,
      body: pendingQuestion,
      sequence: 1,
      observedAt: 1
    }
    const view = {
      item: () => null,
      itemBody: () => null,
      unsettled: () => [item]
    } as unknown as JournalTimelineView

    const [turnEnded] = providerTimelineSettlement(view, { turnItemId: 'turn' })
    const [sessionEnded] = providerTimelineSettlement(view, 'session')

    expect(turnEnded?.kind === 'item' && cancelCauseOf(turnEnded.body)).toBe('turnEnded')
    expect(sessionEnded?.kind === 'item' && cancelCauseOf(sessionEnded.body)).toBe('agentEnded')
  })
})
