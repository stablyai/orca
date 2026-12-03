import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { findClaudeSwitchSessions } from './claude-session-account-move'

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async () => ({
    foregroundProcess: 'claude',
    hasChildProcesses: true
  }),
  confirmRuntimeTerminalForegroundProcess: async () => 'claude'
}))

const LEAF = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only these tab fields.
    tabsByWorktree: {
      'wt-1': [{ id: 'tab-1', worktreeId: 'wt-1', launchAgent: 'claude' }]
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only ptyIdsByLeafId.
    terminalLayoutsByTabId: { 'tab-1': { ptyIdsByLeafId: { [LEAF]: 'pty-1' } } } as never,
    ptyIdsByTabId: { 'tab-1': ['pty-1'] }
  })
})

const granted = { agentHookConsent: { claude: 'granted' } }

it.each([
  ['hooks on', granted, 'no-session'],
  ['the global switch off', { ...granted, agentStatusHooksEnabled: false }, 'hooks-off'],
  ['Claude turned off', { ...granted, disabledTuiAgents: ['claude'] }, 'hooks-off'],
  [
    'Claude consent does not affect legacy hooks',
    { agentHookConsent: { claude: 'declined' } },
    'no-session'
  ]
])(
  'names why a running Claude pane without a session cannot move with %s',
  async (_, settings, reason) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only these settings.
    useAppStore.setState({ settings: settings as never })
    const found = await findClaudeSwitchSessions({
      owner: { kind: 'local' },
      target: {},
      fromAccountId: 'prev',
      toAccountId: 'next'
    })
    expect(found.cantMove).toEqual([
      { ptyId: 'pty-1', worktreeId: 'wt-1', tabId: 'tab-1', leafId: LEAF, reason }
    ])
  }
)
