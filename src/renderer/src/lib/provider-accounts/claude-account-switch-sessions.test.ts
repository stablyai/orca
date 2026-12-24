import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import { findClaudeSwitchSessions } from '../agent-session/accounts/claude/claude-session-account-move'
import { callOffRestartTypedIn } from './restart-typing-hold'
import { queueClaudeRestarts } from './claude-account-switch-prompt'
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

it('calls off a queued restart typed in since main read its prompt, unless a person chose it', () => {
  const { recordTerminalInput } = useAppStore.getState()
  const pending = () => Object.keys(useAppStore.getState().pendingPaneAccountRestarts)
  const typed = pane('typed')
  const untouched = pane('untouched')
  recordTerminalInput(`${typed.tabId}:${typed.leafId}`, 200)
  recordTerminalInput(`${untouched.tabId}:${untouched.leafId}`, 50)

  queueClaudeRestarts([typed.ptyId, untouched.ptyId], 100)
  expect(callOffRestartTypedIn(typed.ptyId, typed)).toBe(true)
  expect(callOffRestartTypedIn(untouched.ptyId, untouched)).toBe(false)
  expect(pending()).toEqual([untouched.ptyId])

  queueClaudeRestarts([typed.ptyId])
  expect(callOffRestartTypedIn(typed.ptyId, typed)).toBe(false)
})
