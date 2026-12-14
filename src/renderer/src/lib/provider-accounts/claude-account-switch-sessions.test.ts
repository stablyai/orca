import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { ClaudeHostFolders } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { handleRunningClaudeSessionsAfterSwitch } from './claude-account-switch-sessions'

vi.mock('@/lib/provider-accounts/claude-account-switch-unheld-sessions', () => ({
  moveUnheldClaudeSessions: async () => undefined
}))

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async () => ({
    foregroundProcess: 'claude',
    hasChildProcesses: true
  }),
  confirmRuntimeTerminalForegroundProcess: async () => 'claude'
}))

const LEAF_IDLE_A = '11111111-1111-4111-8111-111111111111'
const LEAF_BUSY_A = '22222222-2222-4222-8222-222222222222'
const LEAF_ON_C = '33333333-3333-4333-8333-333333333333'
const LEAF_OWN = '44444444-4444-4444-8444-444444444444'

const ACCOUNTS = [
  {
    id: 'acct-a',
    displayName: 'Account A',
    email: 'acct-a@example.test',
    home: '/fake/claude-accounts/acct-a',
    managedAuthPath: '/fake/claude-accounts/acct-a',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  },
  {
    id: 'acct-b',
    displayName: 'Account B',
    email: 'acct-b@example.test',
    home: '/fake/claude-accounts/acct-b',
    managedAuthPath: '/fake/claude-accounts/acct-b',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  },
  {
    id: 'acct-c',
    displayName: 'Account C',
    email: 'acct-c@example.test',
    home: '/fake/claude-accounts/acct-c',
    managedAuthPath: '/fake/claude-accounts/acct-c',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
]

const HOST_STATE: ClaudeHostFolders = {
  accounts: ACCOUNTS,
  systemDefaultHome: '/fake/home/.claude'
}

function seedPane(args: {
  tabId: string
  leafId: string
  ptyId: string
  configDir: string
  sessionId: string
  state: 'done' | 'working'
}): void {
  const prev = useAppStore.getState()
  const paneKey = `${args.tabId}:${args.leafId}`
  const entries = [...prev.agentStatusByPaneKey.entries()].filter(([key]) => key !== paneKey)
  entries.push([
    paneKey,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch scan and idle check read only these status fields.
    {
      paneKey,
      worktreeId: 'wt-1',
      agentType: 'claude',
      state: args.state,
      stateHistory: [],
      stateStartedAt: 1_700_000_000_000,
      firstStateStartedAt: 1_700_000_000_000,
      providerSession: {
        key: 'session_id',
        id: args.sessionId,
        transcriptPath: `${args.configDir}/projects/demo/${args.sessionId}.jsonl`
      }
    } as never
  ])
  const prevTabs = prev.tabsByWorktree['wt-1'] ?? []
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only these tab fields.
    tabsByWorktree: {
      ...prev.tabsByWorktree,
      'wt-1': [...prevTabs, { id: args.tabId, worktreeId: 'wt-1', launchAgent: 'claude' }]
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only ptyIdsByLeafId.
    terminalLayoutsByTabId: {
      ...prev.terminalLayoutsByTabId,
      [args.tabId]: { ptyIdsByLeafId: { [args.leafId]: args.ptyId } }
    } as never,
    ptyIdsByTabId: {
      ...prev.ptyIdsByTabId,
      [args.tabId]: [args.ptyId]
    },
    agentStatusByPaneKey: prev.agentStatusByPaneKey.replace(entries)
  })
}

const originalRaf = globalThis.requestAnimationFrame
const originalCancelRaf = globalThis.cancelAnimationFrame

beforeEach(() => {
  globalThis.requestAnimationFrame = (cb) => {
    cb(0)
    return 0
  }
  globalThis.cancelAnimationFrame = () => {}
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only managed accounts and policy (omitted -> default 'ask').
    settings: { claudeManagedAccounts: ACCOUNTS } as never
  })
})

afterEach(() => {
  globalThis.requestAnimationFrame = originalRaf
  globalThis.cancelAnimationFrame = originalCancelRaf
})

it('moves idle Claude panes on an older account under default Ask while holding busy panes and leaving target and own-folder panes untouched', async () => {
  seedPane({
    tabId: 'tab-idle-a',
    leafId: LEAF_IDLE_A,
    ptyId: 'pty-idle-a',
    configDir: '/fake/claude-accounts/acct-a',
    sessionId: 'sess-idle-a',
    state: 'done'
  })
  seedPane({
    tabId: 'tab-busy-a',
    leafId: LEAF_BUSY_A,
    ptyId: 'pty-busy-a',
    configDir: '/fake/claude-accounts/acct-a',
    sessionId: 'sess-busy-a',
    state: 'working'
  })
  seedPane({
    tabId: 'tab-on-c',
    leafId: LEAF_ON_C,
    ptyId: 'pty-on-c',
    configDir: '/fake/claude-accounts/acct-c',
    sessionId: 'sess-on-c',
    state: 'done'
  })
  seedPane({
    tabId: 'tab-own',
    leafId: LEAF_OWN,
    ptyId: 'pty-own',
    configDir: '/opt/custom-claude-home',
    sessionId: 'sess-own',
    state: 'done'
  })

  // Switch B -> C when no pane is on B: older-account idle pane A moves, busy pane A stays held.
  const outcome = await handleRunningClaudeSessionsAfterSwitch({
    owner: { kind: 'local' },
    target: { runtime: 'host' },
    before: { state: HOST_STATE, accountId: 'acct-b' },
    after: { state: HOST_STATE, accountId: 'acct-c' }
  })

  expect(outcome).toBe('handled')
  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({
    'pty-idle-a': 'claude'
  })
})
