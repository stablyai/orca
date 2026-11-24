// Forgetting a chat for good takes its ended mark with it, so ended ids never outgrow the chats.
import { describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { forgetAgentSessionChat, forgetIdleAgentSessionRecord } from './agent-session-record-forget'
import { AgentSessionTabTable } from './agent-session-tab-index'
import type { AgentSessionStoreState } from './agent-session-store-state'

describe('forgetting an ended chat', () => {
  it('drops its ended mark with its record, leaving other ended chats', () => {
    const record = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: 'gone',
        claimStatus: 'released',
        ownerProcess: null,
        deathEvidence: { kind: 'exit-observed', detail: 'closed by Orca', observedAt: 1 }
      })
    )
    const tabs = new AgentSessionTabTable([], [], ['gone', 'kept'])
    const state: AgentSessionStoreState = {
      records: new Map([['gone', record]]),
      operations: new Map(),
      retiredClaimKeys: [],
      unreadableRecords: new Map(),
      sessionTabs: tabs
    }

    expect(
      forgetIdleAgentSessionRecord(
        state,
        { sessionId: 'gone', location: record.location, idleBefore: Number.MAX_SAFE_INTEGER },
        []
      )
    ).toBe(true)
    expect(state.records.has('gone')).toBe(false)
    expect(state.records.has('gone-after-clear')).toBe(false)
    expect(tabs.endedSessionIds()).toEqual(['kept'])
  })
})

describe('deleting an ended chat', () => {
  it('drops the ended mark of every session it deletes, leaving other ended chats', () => {
    const released = (sessionId: string) =>
      agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId, claimStatus: 'released', ownerProcess: null })
      )
    const tabs = new AgentSessionTabTable([], [], ['gone', 'gone-after-clear', 'kept'])
    const state: AgentSessionStoreState = {
      records: new Map([
        ['gone', released('gone')],
        ['gone-after-clear', released('gone-after-clear')],
        ['kept', released('kept')]
      ]),
      operations: new Map(),
      retiredClaimKeys: [],
      unreadableRecords: new Map(),
      sessionTabs: tabs
    }

    expect(
      forgetAgentSessionChat(
        state,
        { chatId: 'gone', sessionIds: ['gone', 'gone-after-clear'], conversations: [] },
        []
      )
    ).toBe(true)
    expect(state.records.has('gone')).toBe(false)
    expect(state.records.has('gone-after-clear')).toBe(false)
    expect(tabs.endedSessionIds()).toEqual(['kept'])
  })
})
