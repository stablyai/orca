import { describe, expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { AgentSessionClearIndex } from './agent-session-record-lineage'
import type { AgentSessionStoreState } from './agent-session-store-state'

function clearedRecord(sessionId: string, replacementSessionId: string) {
  return agentSessionRecordFixture({
    sessionId,
    conversationCommand: {
      command: 'clear',
      phase: 'committed',
      state: 'completed',
      replacementSessionId,
      operationId: `clear-${sessionId}`,
      callerKey: 'test'
    }
  })
}

function stateWith(records: ReturnType<typeof clearedRecord>[]): AgentSessionStoreState {
  return {
    records: new Map(records.map((record) => [record.sessionId, record])),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: null
  }
}

describe('AgentSessionClearIndex', () => {
  it('maintains insertion order and O(1) latest predecessor across newest-first removals and repointing', () => {
    const index = new AgentSessionClearIndex(new Map([['succ', new Set(['p1', 'p2', 'p3'])]]))
    expect(index.list('succ')).toEqual(['p1', 'p2', 'p3'])
    expect(index.latest('succ')).toBe('p3')

    const s1 = stateWith([
      clearedRecord('p1', 'succ'),
      clearedRecord('p2', 'succ'),
      clearedRecord('p3', 'succ')
    ])
    const s2 = stateWith([clearedRecord('p1', 'succ'), clearedRecord('p2', 'succ')])
    index.applyCommitted(s1, s2, { upsert: [], remove: ['p3'] })
    expect(index.list('succ')).toEqual(['p1', 'p2'])
    expect(index.latest('succ')).toBe('p2')

    const s3 = stateWith([clearedRecord('p1', 'succ'), clearedRecord('p2', 'succ-2')])
    index.applyCommitted(s2, s3, { upsert: [['p2', '']], remove: [] })
    expect(index.list('succ')).toEqual(['p1'])
    expect(index.latest('succ')).toBe('p1')
    expect(index.list('succ-2')).toEqual(['p2'])
    expect(index.latest('succ-2')).toBe('p2')

    const s4 = stateWith([])
    index.applyCommitted(s3, s4, { upsert: [], remove: ['p1', 'p2'] })
    expect(index.list('succ')).toEqual([])
    expect(index.latest('succ')).toBeNull()
    expect(index.list('succ-2')).toEqual([])
    expect(index.latest('succ-2')).toBeNull()
  })
})
