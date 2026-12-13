import { beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  answerClaudeAccountSwitchPrompt,
  getClaudeAccountSwitchPrompt,
  handleRunningClaudeSessionsAfterSwitch
} from './claude-account-switch-sessions'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn()
  })
}))

const LEAF = '11111111-1111-4111-8111-111111111111'
vi.mock('../agent-session/accounts/claude/claude-session-account-move', () => ({
  findQueuedClaudeRestartsOnAccount: () => [],
  findClaudeSwitchSessions: async () => ({
    onAccount: [{ ptyId: 'pty-1', worktreeId: 'wt-1', tabId: 'tab-1', leafId: LEAF }],
    elsewhere: [],
    cantMove: []
  })
}))
vi.mock('./claude-account-switch-unheld-sessions', () => ({
  moveUnheldClaudeSessions: async () => undefined
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only saved accounts.
const HOST = { accounts: [] } as unknown as ClaudeHostFolders
const SWITCH = {
  owner: { kind: 'local' } as const,
  target: { runtime: 'host' } as const,
  before: { state: HOST, accountId: 'old' },
  after: { state: HOST, accountId: 'new' }
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only this setting.
    settings: { claudeAccountSwitchRunningSessions: 'choose' } as GlobalSettings,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restarts read only ptyIdsByLeafId.
    terminalLayoutsByTabId: { 'tab-1': { ptyIdsByLeafId: { [LEAF]: 'pty-1' } } } as never
  })
})

it('opens the Ask picker only for a switch made here, never for one made elsewhere or automatically', async () => {
  const updateSettings = vi.fn(async () => {})
  useAppStore.setState({ updateSettings })
  await handleRunningClaudeSessionsAfterSwitch({ ...SWITCH, madeElsewhere: true })
  expect(getClaudeAccountSwitchPrompt()).toBeNull()
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'claude' })

  useAppStore.setState({ pendingPaneAccountRestarts: {} })
  await handleRunningClaudeSessionsAfterSwitch(SWITCH)
  expect(getClaudeAccountSwitchPrompt()?.sessions.onAccount).toHaveLength(1)
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})

  answerClaudeAccountSwitchPrompt('restart', { ptyIds: ['pty-1'], dontAskAgain: true })
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'claude' })
  expect(updateSettings).toHaveBeenCalledWith({ claudeAccountSwitchRunningSessions: 'ask' })
  expect(toast.success).toHaveBeenCalled()
})
