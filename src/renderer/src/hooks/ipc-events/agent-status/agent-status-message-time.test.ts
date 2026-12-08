import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { createAgentStatusEventApplicator } from '@/hooks/ipc-events/agent-status/agent-status-event-applicator'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
const routing = { tabId: 'tab-a', worktreeId: 'wt-a' }
const session = { key: 'session_id' as const, id: '11111111-1111-4111-8111-111111111111' }

it('retains a message clock through tool and undated updates only for the same conversation', () => {
  useAppStore.setState({
    workspaceSessionReady: true,
    tabsByWorktree: { 'wt-a': [makeTab({ id: 'tab-a', worktreeId: 'wt-a' })] }
  })
  const apply = createAgentStatusEventApplicator({
    pendingAgentStatusEvents: [],
    transientClearWatermarkByConnectionId: new Map(),
    enqueuePendingAgentStatus: () => {
      throw new Error('unrouted test pane')
    }
  })
  let receivedAt = 3000
  const write = (fields: Partial<AgentStatusIpcPayload>) => {
    const event: AgentStatusIpcPayload = {
      paneKey,
      ...routing,
      state: 'working',
      agentType: 'claude',
      prompt: 'hi',
      receivedAt: receivedAt++,
      stateStartedAt: 3000,
      connectionId: null,
      ...fields
    }
    expect(apply(event)).toBe('applied')
    return useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.latestMessageAt
  }
  expect(write({ providerSession: session, latestMessageAt: 2345, turnStartedAt: 2200 })).toBe(2345)
  expect(write({ toolName: 'Read' })).toBe(2345)
  expect(write({ latestMessageAt: -1 })).toBe(2345)
  expect(
    write({ providerSession: { ...session, id: '22222222-2222-4222-8222-222222222222' } })
  ).toBeUndefined()
  expect(useAppStore.getState().agentStatusByPaneKey.get(paneKey)?.turnStartedAt).toBeUndefined()
  expect(write({ orcaSessionId: 'first', latestMessageAt: 2800 })).toBe(2800)
  expect(write({ orcaSessionId: 'second' })).toBeUndefined()
  const observation = {
    origin: 'hook',
    kind: 'transition',
    authorityId: 'host',
    incarnation: 1,
    revision: 1,
    observedAt: 3000
  } as const
  expect(write({ state: 'done', observation, latestMessageAt: 2900 })).toBe(2900)
  expect(
    write({ toolName: 'Read', stateStartedAt: 3010, observation: { ...observation, revision: 2 } })
  ).toBe(2900)
  expect(write({ observation: { ...observation, incarnation: 2, revision: 3 } })).toBeUndefined()
})
