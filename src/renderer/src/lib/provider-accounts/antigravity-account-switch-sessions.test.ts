import { beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveAgentAccountRestartResumeStartup } from '../agent-session/accounts/agent-account-restart-startup'
import {
  answerAntigravityAccountSwitchPrompt,
  getAntigravityAccountSwitchPrompt,
  handleRunningAntigravityTerminalsAfterSwitch
} from './antigravity-account-switch-sessions'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn()
  })
}))

vi.mock('../agent-session/accounts/agent-account-restart-startup', () => ({
  resolveAgentAccountRestartResumeStartup: vi.fn()
}))

const LEAF = '11111111-1111-4111-8111-111111111111'
const SWITCH = {
  previousAccountId: 'prev',
  accountId: 'next',
  terminals: [{ ptyId: 'pty-1', accountId: 'prev' }],
  accountEmails: { prev: 'old@example.com', next: 'new@example.com' }
}

function withPolicy(policy: GlobalSettings['antigravityAccountSwitchRunningSessions']): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only this setting.
    settings: { antigravityAccountSwitchRunningSessions: policy } as GlobalSettings
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(resolveAgentAccountRestartResumeStartup).mockReturnValue(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pane lookup reads only tab ids.
    tabsByWorktree: { 'wt-1': [{ id: 'tab-1' }] } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pane lookup reads only ptyIdsByLeafId.
    terminalLayoutsByTabId: { 'tab-1': { ptyIdsByLeafId: { [LEAF]: 'pty-1' } } } as never,
    ptyIdsByTabId: { 'tab-1': ['pty-1'] }
  })
})

it('restarts idle resumable sessions immediately without a modal under default policy', () => {
  withPolicy('ask')
  const paneKey = makePaneKey('tab-1', LEAF)
  const currentStatuses = useAppStore.getState().agentStatusByPaneKey
  useAppStore.setState({
    agentStatusByPaneKey: currentStatuses.replace([
      [
        paneKey,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: clean done entry satisfies idle verification.
        {
          paneKey,
          agentType: 'antigravity',
          state: 'done',
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          leafId: LEAF,
          stateStartedAt: 1,
          stateHistory: []
        } as never
      ]
    ])
  })
  vi.mocked(resolveAgentAccountRestartResumeStartup).mockReturnValue({
    command: 'agy --resume abc',
    startupCommandDelivery: 'shell-ready',
    launchAgent: 'antigravity'
  })
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH)).toBe('handled')
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })
  expect(getAntigravityAccountSwitchPrompt()).toBeNull()
})

it('holds unmonitored, draft, or busy sessions with a persistent Restart now toast instead of a modal', () => {
  withPolicy('ask')
  const paneKey = makePaneKey('tab-1', LEAF)
  const currentStatuses = useAppStore.getState().agentStatusByPaneKey
  useAppStore.setState({
    agentStatusByPaneKey: currentStatuses.replace([
      [
        paneKey,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentStatusEntry for busy check + projection.
        {
          paneKey,
          agentType: 'antigravity',
          state: 'working',
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          leafId: LEAF,
          stateStartedAt: 1,
          stateHistory: []
        } as never
      ]
    ])
  })
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH)).toBe('handled')
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})
  expect(getAntigravityAccountSwitchPrompt()).toBeNull()

  const toastOptions = vi.mocked(toast.success).mock.calls.at(-1)?.[1]
  expect(toastOptions).toMatchObject({
    duration: Number.POSITIVE_INFINITY,
    action: { label: 'Restart now' }
  })
  const action = toastOptions?.action
  if (action && typeof action === 'object' && 'onClick' in action) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sonner toast test mock passes click handler.
    action.onClick({} as never)
  }
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })
})

it('holds a resumable session whose status entry is missing or has an unsent draft', () => {
  withPolicy('ask')
  vi.mocked(resolveAgentAccountRestartResumeStartup).mockReturnValue({
    command: 'agy --resume abc',
    startupCommandDelivery: 'shell-ready',
    launchAgent: 'antigravity'
  })
  // No status entry in agentStatusByPaneKey -> unmonitored pane must not be silently killed.
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH)).toBe('handled')
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})
  expect(vi.mocked(toast.success).mock.calls.at(-1)?.[1]).toMatchObject({
    duration: Number.POSITIVE_INFINITY,
    action: { label: 'Restart now' }
  })
})

it('preserves the Review path when both held sessions and sessions on another account exist', () => {
  withPolicy('ask')
  const secondLeaf = '22222222-2222-4222-8222-222222222222'
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pane lookup reads only ptyIdsByLeafId.
    terminalLayoutsByTabId: {
      'tab-1': { ptyIdsByLeafId: { [LEAF]: 'pty-1', [secondLeaf]: 'pty-2' } }
    } as never,
    ptyIdsByTabId: { 'tab-1': ['pty-1', 'pty-2'] }
  })
  handleRunningAntigravityTerminalsAfterSwitch({
    ...SWITCH,
    terminals: [
      { ptyId: 'pty-1', accountId: 'prev' },
      { ptyId: 'pty-2', accountId: 'third' }
    ],
    accountEmails: { prev: 'old@example.com', next: 'new@example.com', third: 'third@example.com' }
  })
  const toastOptions = vi.mocked(toast.success).mock.calls.at(-1)?.[1]
  expect(toastOptions).toMatchObject({
    action: { label: 'Restart now' },
    cancel: { label: 'Review' }
  })
  const cancel = toastOptions?.cancel
  if (cancel && typeof cancel === 'object' && 'onClick' in cancel) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sonner toast test mock passes click handler.
    cancel.onClick({} as never)
  }
  expect(getAntigravityAccountSwitchPrompt()?.review).toBe(true)
  expect(getAntigravityAccountSwitchPrompt()?.sessions.elsewhere).toHaveLength(1)
})

it('restarts at once for a switch made elsewhere, since nobody here can click a toast', () => {
  withPolicy('ask')
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH, true)).toBe('handled')
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })
  expect(getAntigravityAccountSwitchPrompt()).toBeNull()
})

it('opens the Ask picker only for a switch made here, never for one made elsewhere or automatically', () => {
  withPolicy('choose')
  const updateSettings = vi.fn(async () => {})
  useAppStore.setState({ updateSettings })
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH, true)).toBe('handled')
  expect(getAntigravityAccountSwitchPrompt()).toBeNull()
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })

  useAppStore.setState({ pendingPaneAccountRestarts: {} })
  expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH)).toBe('handled')
  expect(getAntigravityAccountSwitchPrompt()?.sessions.onAccount).toHaveLength(1)
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})

  answerAntigravityAccountSwitchPrompt('restart', { ptyIds: ['pty-1'], dontAskAgain: true })
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })
  expect(updateSettings).toHaveBeenCalledWith({ antigravityAccountSwitchRunningSessions: 'ask' })
  expect(toast.success).toHaveBeenCalledWith(
    expect.stringContaining('new@example.com'),
    expect.anything()
  )
})

it('drops a queued restart once a switch back leaves its terminal on the selected account', () => {
  withPolicy('restart')
  handleRunningAntigravityTerminalsAfterSwitch(SWITCH)
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })

  handleRunningAntigravityTerminalsAfterSwitch({
    ...SWITCH,
    previousAccountId: 'next',
    accountId: 'prev',
    terminals: []
  })
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})
})

it('supersedes listed and unlisted Antigravity restarts when the next switch keeps terminals running', () => {
  withPolicy('restart')
  handleRunningAntigravityTerminalsAfterSwitch(SWITCH)
  const store = useAppStore.getState()
  store.queuePaneAccountRestarts(['unlisted'], 'antigravity')
  store.queuePaneAccountRestarts(['claude'], 'claude')
  store.queuePaneAccountRestarts(['codex'], 'codex')

  handleRunningAntigravityTerminalsAfterSwitch({
    ...SWITCH,
    terminals: [{ ptyId: 'pty-1', accountId: 'prev' }],
    accountId: 'later',
    keepRunning: true
  })

  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({
    claude: 'claude',
    codex: 'codex'
  })
})

it('keeps a listed queued restart when the next switch still allows it', () => {
  withPolicy('restart')
  useAppStore.getState().queuePaneAccountRestarts(['pty-1', 'unlisted'], 'antigravity')
  handleRunningAntigravityTerminalsAfterSwitch({
    ...SWITCH,
    terminals: [{ ptyId: 'pty-1', accountId: 'third' }]
  })
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ 'pty-1': 'antigravity' })
})

it.each([undefined, true as const])(
  'never restarts under Keep (made elsewhere: %s)',
  (elsewhere) => {
    withPolicy('keep')
    expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH, elsewhere)).toBe(
      'show-confirmation'
    )
    expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})
    expect(getAntigravityAccountSwitchPrompt()).toBeNull()
  }
)

it('holds a locally-idle pane when host terminal attention reports remote draft input', async () => {
  withPolicy('ask')
  const paneKey = makePaneKey('tab-1', LEAF)
  const currentStatuses = useAppStore.getState().agentStatusByPaneKey
  useAppStore.setState({
    agentStatusByPaneKey: currentStatuses.replace([
      [
        paneKey,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: clean done entry satisfies local idle check.
        {
          paneKey,
          agentType: 'antigravity',
          state: 'done',
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          leafId: LEAF,
          stateStartedAt: 100,
          stateHistory: []
        } as never
      ]
    ])
  })
  vi.mocked(resolveAgentAccountRestartResumeStartup).mockReturnValue({
    command: 'agy --resume abc',
    startupCommandDelivery: 'shell-ready',
    launchAgent: 'antigravity'
  })
  const getTerminalAttention = vi
    .fn()
    .mockResolvedValue({ 'pty-1': { shownRemotely: false, lastInputAt: 250 } })
  const originalWindow = globalThis.window
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only window.api.pty.getTerminalAttention.
  globalThis.window = { api: { pty: { getTerminalAttention } } } as never
  try {
    expect(handleRunningAntigravityTerminalsAfterSwitch(SWITCH)).toBe('handled')
    await vi.waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalled()
    })
    expect(getTerminalAttention).toHaveBeenCalledWith(['pty-1'])
    expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({})
    expect(vi.mocked(toast.success).mock.calls.at(-1)?.[1]).toMatchObject({
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Restart now' }
    })
  } finally {
    globalThis.window = originalWindow
  }
})
