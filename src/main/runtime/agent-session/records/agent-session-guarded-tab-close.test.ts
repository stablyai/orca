import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  applyAgentSessionStoreCommand,
  type AgentSessionStoreCommand
} from './agent-session-store-command'
import type { AgentSessionStoreState } from './agent-session-store-state'
import { AgentSessionTabTable } from './agent-session-tab-table'

it('retires only the captured, still-idle tab and preserves its conversation record', () => {
  const record = agentSessionRecordFixture({
    sessionId: 'session',
    updatedAt: 41,
    lastTurn: { state: 'settled', at: 41, reply: 'Saved reply' }
  })
  const tabs = new AgentSessionTabTable([['pane-2', 'session']])
  const state: AgentSessionStoreState = {
    records: new Map([['session', record]]),
    operations: new Map(),
    retiredClaimKeys: [],
    unreadableRecords: new Map(),
    sessionTabs: tabs
  }
  const close: AgentSessionStoreCommand = {
    kind: 'tab-visibility',
    sessionId: 'session',
    visible: false,
    legacyTabIds: [],
    expected: { tabId: 'pane-1', workspaceId: 'workspace-1', updatedAt: 40, runtimeFence: 1 }
  }
  expect(() => applyAgentSessionStoreCommand(state, close)).toThrow('chat_tab_changed')
  expect(tabs.tabIdFor('session')).toBe('pane-2')
  close.expected = { tabId: 'pane-2', workspaceId: 'workspace-1', updatedAt: 40, runtimeFence: 1 }
  expect(() => applyAgentSessionStoreCommand(state, close)).toThrow('chat_tab_changed')
  close.expected.updatedAt = 41
  expect(applyAgentSessionStoreCommand(state, close)).toBe('pane-2')
  expect(tabs.tabIdFor('session')).toBeUndefined()
  expect(state.records.get('session')?.lastTurn?.reply).toBe('Saved reply')
})
