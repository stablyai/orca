import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { latestNativeChatOrcaStopCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import {
  planStaleStructuredAgentSessionState,
  type StaleStructuredAgentSessionStateJournal
} from './structured-agent-session-stale-state-settlement'

const FENCE = 3

// A background task the first turn started was still running when the machine went down, after
// a later turn had finished.
const items: AgentJournalRenderItem[] = [
  {
    itemId: 'turn-1',
    revision: 1,
    body: { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'success' },
    sequence: 1,
    observedAt: 0
  },
  {
    itemId: 'msg-1',
    revision: 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'background-task',
          taskId: 'bg-1',
          kind: 'command',
          label: 'build',
          state: 'working'
        }
      ]
    },
    turnScope: { kind: 'turn', turnItemId: 'turn-1' },
    sequence: 2,
    observedAt: 0
  },
  {
    itemId: 'turn-2',
    revision: 1,
    body: { kind: 'turn', turnId: 't2', state: 'completed', outcome: 'success' },
    sequence: 3,
    observedAt: 0
  }
]

const journal: StaleStructuredAgentSessionStateJournal = {
  itemFence: () => FENCE,
  lastProviderActivityAt: () => undefined,
  stopMarks: { latest: () => null, personStopDecides: () => false },
  cursor: () => ({ epoch: 'e', sequence: 3 }),
  statusRead: () => ({ items }),
  itemBody: (itemId) => items.find((item) => item.itemId === itemId)?.body ?? null,
  inputOrder: { recoverableSubmissions: () => [] }
}

describe('a dead agent whose finished lead left background work running', () => {
  it('gets a stop row in the newest turn, which offers Continue', () => {
    const { mutations } = planStaleStructuredAgentSessionState({
      journal,
      sessionId: 'chat',
      fence: FENCE + 1,
      acquisitionGeneration: null,
      deathEvidence: {
        kind: 'pid-absent',
        detail: '',
        observedAt: 100,
        ownerFence: FENCE,
        runtimeEnd: 'reboot'
      }
    })
    const row = mutations.find(
      (mutation) => mutation.kind === 'item' && mutation.body.kind === 'status'
    )
    expect(row?.kind === 'item' ? row.turnScope : null).toEqual({
      kind: 'turn',
      turnItemId: 'turn-2'
    })
    const settled: AgentJournalRenderItem[] =
      row?.kind === 'item'
        ? [
            ...items,
            {
              itemId: 'stop',
              revision: 1,
              body: row.body,
              turnScope: row.turnScope,
              sequence: 4,
              observedAt: 0
            }
          ]
        : items
    expect(latestNativeChatOrcaStopCut(settled, [])).toEqual({
      turnItemId: 'turn-2',
      cause: 'reboot'
    })
  })
})
