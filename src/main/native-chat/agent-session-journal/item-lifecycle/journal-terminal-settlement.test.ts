import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AgentJournalItemBodySchema } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type {
  AgentJournalQuestionItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { backgroundTaskJournalBody } from '../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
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

  it('settles a shell background task from a later-turn background-result', () => {
    const bgItem: AgentJournalRenderItem = {
      itemId: agentJournalItemKey({
        provider: 'legacy',
        agent: 'opencode2',
        sessionId: 's',
        recordId: 'background-task:sh_1'
      }),
      revision: 1,
      sequence: 1,
      observedAt: 1,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body: backgroundTaskJournalBody({
        type: 'background-task',
        taskId: 'sh_1',
        kind: 'command',
        label: 'grep publish-hub',
        state: 'working'
      })
    }
    const resultItem: AgentJournalRenderItem = {
      itemId: agentJournalItemKey({
        provider: 'legacy',
        agent: 'opencode2',
        sessionId: 's',
        recordId: 'msg-bg-result'
      }),
      revision: 1,
      sequence: 2,
      observedAt: 2,
      turnScope: { kind: 'turn', turnItemId: 'turn-2' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [
          {
            type: 'text',
            text: '<background-result kind="shell" id="sh_1" state="completed">done</background-result>'
          }
        ]
      }
    }
    const items = [bgItem, resultItem]
    const byId = new Map(items.map((item) => [item.itemId, item]))
    const view: JournalTimelineView = {
      item: (itemId) => byId.get(itemId) ?? null,
      itemBody: (itemId) => byId.get(itemId)?.body ?? null,
      hasVisibleProviderItemKey: () => false,
      newestTurn: () => null,
      newestWithKeyPrefix: () => null,
      withKeyPrefix: () => [],
      contextWindowHeld: () => false,
      unsettled: (turnItemId) =>
        turnItemId === null
          ? items
          : items.filter(
              (item) => item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turnItemId
            ),
      stopDecidesTurn: () => false,
      stopDecidesFailure: () => false
    }

    const mutations = providerTimelineSettlement(view, { turnItemId: 'turn-2' })
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({
      kind: 'item',
      body: {
        kind: 'message',
        blocks: [
          { type: 'text', text: expect.stringContaining('finished') },
          { type: 'background-task', taskId: 'sh_1', state: 'done' }
        ]
      }
    })
  })
})
