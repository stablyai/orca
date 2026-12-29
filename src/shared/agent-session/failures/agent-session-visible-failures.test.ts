import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from './agent-session-failure'
import { agentSessionFailureWords } from './agent-session-failure-words'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  agentSessionUnresolvedFailureRows,
  isAgentSessionSetupFailureKind
} from './agent-session-visible-failures'

function failureRow(
  itemId: string,
  sequence: number,
  kind: 'notSignedIn' | 'providerSafetyStopped'
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'status',
      tone: 'error',
      ...agentSessionFailureWords(agentSessionFailureFact(kind), {
        agentName: 'Codex',
        surface: 'row'
      })
    }
  }
}

function successfulTurnRow(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body: { kind: 'turn', turnId: itemId, state: 'completed', outcome: 'success' }
  }
}

describe('agentSessionUnresolvedFailureRows', () => {
  it('tracks a safety-stop row as unresolved without calling it a setup failure', () => {
    expect(isAgentSessionSetupFailureKind('providerSafetyStopped')).toBe(false)
    expect(
      agentSessionUnresolvedFailureRows([failureRow('safety-1', 1, 'providerSafetyStopped')], {
        sentMessages: true
      })
    ).toEqual(['safety-1'])
    expect(
      agentSessionUnresolvedFailureRows([failureRow('sign-in-1', 1, 'notSignedIn')], {
        sentMessages: false
      })
    ).toEqual(['sign-in-1'])
  })

  it('resolves a safety-stop row once a later turn succeeded', () => {
    expect(
      agentSessionUnresolvedFailureRows(
        [failureRow('safety-1', 1, 'providerSafetyStopped'), successfulTurnRow('turn-2', 2)],
        { sentMessages: true }
      )
    ).toEqual([])
  })
})
