import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { findClaudeSwitchSessions } from '../agent-session/accounts/claude/claude-session-account-move'
import { handleRunningClaudeSessionsAfterSwitch } from './claude-account-switch-sessions'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() })
}))

vi.mock('../agent-session/accounts/claude/claude-session-account-move', () => ({
  findClaudeSwitchSessions: vi.fn(),
  findQueuedClaudeRestartsOnAccount: () => []
}))

vi.mock('./claude-account-switch-unheld-sessions', () => ({
  moveUnheldClaudeSessions: async () => undefined
}))

const pane = (tabId: string) => ({
  ptyId: `pty-${tabId}`,
  worktreeId: 'wt-1',
  tabId,
  leafId: '11111111-1111-4111-8111-111111111111'
})

const accounts = (activeAccountId: string): ClaudeRateLimitAccountsState => ({
  accounts: [],
  activeAccountId,
  activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
})

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('restarts every terminal but the ones with unsent text when the CLI or a phone switches', async () => {
  vi.mocked(findClaudeSwitchSessions).mockResolvedValue({
    onAccount: ['idle', 'draft', 'busy'].map(pane),
    elsewhere: [],
    cantMove: []
  })

  await handleRunningClaudeSessionsAfterSwitch({
    owner: { kind: 'local' },
    target: { runtime: 'host' },
    before: { state: accounts('prev'), accountId: 'prev' },
    after: { state: accounts('next'), accountId: 'next' },
    madeElsewhere: true,
    unsentPtyIds: ['pty-draft']
  })

  expect(Object.keys(useAppStore.getState().pendingPaneAccountRestarts).sort()).toEqual([
    'pty-busy',
    'pty-idle'
  ])
})
