import { expect, it } from 'vitest'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { getChatPromptCacheStartedAt } from './prompt-cache-timer-selection'

const settled: AgentStatusEntry = {
  paneKey: chatPaneKey('session-1'),
  agentType: 'claude',
  state: 'done',
  prompt: 'Explain the result',
  updatedAt: 2000,
  stateStartedAt: 1000,
  stateHistory: []
}

it('dates a Claude chat’s cache from its main agent’s last finished turn', () => {
  expect(getChatPromptCacheStartedAt(settled)).toBe(1000)
  // A running child keeps the row working after the main agent's turn has ended.
  const childRunning: AgentStatusEntry = {
    ...settled,
    state: 'working',
    stateStartedAt: 500,
    mainAgent: { state: 'done', stateStartedAt: 1500 }
  }
  expect(getChatPromptCacheStartedAt(childRunning)).toBe(1500)
})

it.each<[string, Partial<AgentStatusEntry>]>([
  ['a running turn', { state: 'working' }],
  ['an opened chat without a turn', { sessionBoundary: true }],
  [
    'a rejected launch',
    { prompt: '', mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1000 } }
  ],
  ['another agent', { agentType: 'codex' }],
  ['a terminal pane', { paneKey: 'tab-1:00000000-0000-4000-8000-000000000001' }]
])('starts no countdown for %s', (_, change) => {
  expect(getChatPromptCacheStartedAt({ ...settled, ...change })).toBeNull()
})
