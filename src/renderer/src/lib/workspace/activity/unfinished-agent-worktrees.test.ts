import { expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { getWorktreeIdsWithUnfinishedAgent } from './unfinished-agent-worktrees'

const LEAF = '11111111-1111-4111-8111-111111111111'

function status(paneKey: string, overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  // Hours old: past the freshness window that "live agent" uses.
  return {
    state: 'blocked',
    prompt: 'Allow the edit?',
    agentType: 'claude',
    paneKey,
    updatedAt: 1,
    stateStartedAt: 1,
    stateHistory: [],
    ...overrides
  }
}

it('counts agents still working or asking the user, however old their status', () => {
  const statuses = new Map<string, AgentStatusEntry>([
    ['live-tab', status(`live-tab:${LEAF}`)],
    ['dead-tab', status(`dead-tab:${LEAF}`, { state: 'waiting' })],
    ['done-tab', status(`done-tab:${LEAF}`, { state: 'done' })],
    ['restored', status(`restored-tab:${LEAF}`, { restoredUnconfirmed: true })],
    ['chat', status(chatPaneKey('session-1'), { state: 'working', worktreeId: 'chat-wt' })]
  ])
  const tabsByWorktree = {
    'live-wt': [{ id: 'live-tab' }],
    'dead-wt': [{ id: 'dead-tab' }],
    'done-wt': [{ id: 'done-tab' }],
    'restored-wt': [{ id: 'restored-tab' }]
  }
  const ptyIdsByTabId = {
    'live-tab': ['pty-1'],
    'done-tab': ['pty-2'],
    'restored-tab': ['pty-3']
  }

  expect(getWorktreeIdsWithUnfinishedAgent(statuses, tabsByWorktree, ptyIdsByTabId)).toEqual(
    new Set(['live-wt', 'chat-wt'])
  )
})
