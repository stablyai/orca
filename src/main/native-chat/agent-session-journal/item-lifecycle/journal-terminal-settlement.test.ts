import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AgentJournalItemBodySchema } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type {
  AgentJournalQuestionItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { providerTimelineSettlement } from '../../agent-session-timeline/provider-timeline-settlement'
import {
  providerTimelineRequestRows,
  resolveProviderTimelineSettlement
} from '../../agent-session-timeline/provider-timeline-writer-resolution'
import type { JournalTimelineView } from '../writing/journal-timeline-view'
import { terminalAgentJournalBody } from './journal-terminal-settlement'

const pendingQuestion: AgentJournalQuestionItem = {
  kind: 'question',
  question: 'Which branch?',
  options: [{ id: 'main', label: 'main' }],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}

function timelineView(item: AgentJournalRenderItem): JournalTimelineView {
  const read = (itemId: string) => (itemId === item.itemId ? item : null)
  return {
    item: read,
    itemBody: (itemId) => read(itemId)?.body ?? null,
    hasVisibleProviderItemKey: () => false,
    newestTurn: () => null,
    newestWithKeyPrefix: () => null,
    withKeyPrefix: () => [],
    contextWindowHeld: () => false,
    unsettled: () => [item],
    stopDecidesTurn: () => false,
    stopDecidesFailure: () => false
  }
}

describe('cancel cause on settled prompts', () => {
  it('records why an unanswered prompt was cancelled, and the journal schema keeps it', () => {
    const settled = terminalAgentJournalBody(pendingQuestion, null, 'restarted')

    const cancelled = { resolution: { state: 'cancelled', cancelCause: 'restarted' } }
    expect(settled).toMatchObject(cancelled)
    expect(AgentJournalItemBodySchema.parse(settled)).toMatchObject(cancelled)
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
    const view = timelineView(item)

    expect(providerTimelineSettlement(view, { turnItemId: 'turn' })).toMatchObject([
      { body: { resolution: { state: 'cancelled', cancelCause: 'turnEnded' } } }
    ])
    expect(providerTimelineSettlement(view, 'session')).toMatchObject([
      { body: { resolution: { state: 'cancelled', cancelCause: 'agentEnded' } } }
    ])
  })

  it("records a provider's withdrawn request as aborted unless it names the Stop or exit", () => {
    const request = { agent: 'opencode', sessionId: 's', generation: 'g', key: 'k' } as const
    const { next } = providerTimelineRequestRows(request, () => null)
    const view = timelineView({
      itemId: next.itemId,
      revision: 1,
      body: pendingQuestion,
      sequence: 1,
      observedAt: 1
    })

    expect(
      resolveProviderTimelineSettlement(view, { kind: 'request-withdrawn', request })
    ).toMatchObject([{ body: { resolution: { state: 'cancelled', cancelCause: 'aborted' } } }])
    for (const cause of ['turnEnded', 'agentEnded'] as const) {
      expect(
        resolveProviderTimelineSettlement(view, { kind: 'request-withdrawn', request, cause })
      ).toMatchObject([{ body: { resolution: { state: 'cancelled', cancelCause: cause } } }])
    }
  })
})
