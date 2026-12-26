import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'
import { buildPaneAccountRestartStartup } from '../agent-account-restart-startup'
import { findClaudeSwitchSessions } from './claude-session-account-move'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() })
}))

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async () => ({ foregroundProcess: 'claude' }),
  confirmRuntimeTerminalForegroundProcess: async () => 'claude'
}))

vi.mock('@/lib/provider-accounts/claude-account-switch-unheld-sessions', () => ({
  moveUnheldClaudeSessions: async () => undefined
}))

const WORKTREE_ID = 'wt-1'
const SHARED_TAB = 'tab-shared'
const SHARED_LEAF = '11111111-1111-4111-8111-111111111111'
const SHARED_PTY = 'pty-shared'
const OWN_TAB = 'tab-own'
const OWN_LEAF = '22222222-2222-4222-8222-222222222222'
const OWN_PTY = 'pty-own'
const CODEX_TAB = 'tab-codex'
const CODEX_LEAF = '33333333-3333-4333-8333-333333333333'
const CODEX_PTY = 'pty-codex'

const ACCT_A_HOME = '/tmp/fake-claude-acct-a'
const ACCT_B_HOME = '/tmp/fake-claude-acct-b'
const SHARED_ID = '28db7e98-0000-4000-8000-000000000002'
const OWN_ID = '28db7e98-0000-4000-8000-000000000003'
const CODEX_ID = '019b-codex-shared'

const accountsState = (activeAccountId: string): ClaudeRateLimitAccountsState => ({
  accounts: [
    {
      id: 'acct-a',
      email: 'a@example.test',
      home: ACCT_A_HOME,
      organizationUuid: 'org-a',
      organizationName: 'Org A',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    },
    {
      id: 'acct-b',
      email: 'b@example.test',
      home: ACCT_B_HOME,
      organizationUuid: 'org-b',
      organizationName: 'Org B',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ],
  activeAccountId,
  activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
})

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const base = useAppStore.getState()
  useAppStore.setState({
    settings: {
      ...base.settings,
      agentStatusHooksEnabled: true,
      claudeAccountSwitchRunningSessions: 'ask',
      claudeManagedAccounts: [
        { id: 'acct-a', email: 'a@example.test', managedAuthPath: ACCT_A_HOME },
        { id: 'acct-b', email: 'b@example.test', managedAuthPath: ACCT_B_HOME }
      ]
    } as never,
    tabsByWorktree: {
      [WORKTREE_ID]: [
        { id: SHARED_TAB, worktreeId: WORKTREE_ID, ptyId: SHARED_PTY, title: 'Shared' } as never,
        { id: OWN_TAB, worktreeId: WORKTREE_ID, ptyId: OWN_PTY, title: 'Own' } as never,
        { id: CODEX_TAB, worktreeId: WORKTREE_ID, ptyId: CODEX_PTY, title: 'Codex' } as never
      ]
    },
    ptyIdsByTabId: {
      [SHARED_TAB]: [SHARED_PTY],
      [OWN_TAB]: [OWN_PTY],
      [CODEX_TAB]: [CODEX_PTY]
    },
    terminalLayoutsByTabId: {
      [SHARED_TAB]: {
        root: { type: 'leaf', leafId: SHARED_LEAF },
        ptyIdsByLeafId: { [SHARED_LEAF]: SHARED_PTY }
      } as never,
      [OWN_TAB]: {
        root: { type: 'leaf', leafId: OWN_LEAF },
        ptyIdsByLeafId: { [OWN_LEAF]: OWN_PTY }
      } as never,
      [CODEX_TAB]: {
        root: { type: 'leaf', leafId: CODEX_LEAF },
        ptyIdsByLeafId: { [CODEX_LEAF]: CODEX_PTY }
      } as never
    }
  })
  const now = Date.now()
  const store = useAppStore.getState()
  store.setAgentStatus(
    makePaneKey(SHARED_TAB, SHARED_LEAF),
    { state: 'done', prompt: '', agentType: 'claude' },
    undefined,
    { updatedAt: now },
    { tabId: SHARED_TAB, worktreeId: WORKTREE_ID, connectionId: null },
    {
      providerSession: {
        key: 'session_id',
        id: SHARED_ID,
        transcriptPath: `${ACCT_A_HOME}/projects/repo/${SHARED_ID}.jsonl`
      },
      executionHost: 'shared'
    }
  )
  store.setAgentStatus(
    makePaneKey(OWN_TAB, OWN_LEAF),
    { state: 'done', prompt: '', agentType: 'claude' },
    undefined,
    { updatedAt: now },
    { tabId: OWN_TAB, worktreeId: WORKTREE_ID, connectionId: null },
    {
      providerSession: {
        key: 'session_id',
        id: OWN_ID,
        transcriptPath: `${ACCT_A_HOME}/projects/repo/${OWN_ID}.jsonl`
      }
    }
  )
  store.setAgentStatus(
    makePaneKey(CODEX_TAB, CODEX_LEAF),
    { state: 'done', prompt: '', agentType: 'codex' },
    undefined,
    { updatedAt: now },
    { tabId: CODEX_TAB, worktreeId: WORKTREE_ID, connectionId: null },
    {
      providerSession: { key: 'session_id', id: CODEX_ID },
      executionHost: 'shared'
    }
  )
})

it('leaves a shared Claude viewer alone and not stranded on manual switch while moving an ordinary pane once and keeping shared Codex resumable', async () => {
  expect(
    buildPaneAccountRestartStartup('claude', {
      tabId: SHARED_TAB,
      leafId: SHARED_LEAF,
      worktreeId: WORKTREE_ID
    })
  ).toBeNull()
  expect(
    buildPaneAccountRestartStartup('claude', {
      tabId: OWN_TAB,
      leafId: OWN_LEAF,
      worktreeId: WORKTREE_ID
    })?.resumeProviderSession?.id
  ).toBe(OWN_ID)
  expect(
    buildPaneAccountRestartStartup('codex', {
      tabId: CODEX_TAB,
      leafId: CODEX_LEAF,
      worktreeId: WORKTREE_ID
    })?.resumeProviderSession?.id
  ).toBe(CODEX_ID)

  const stranded: string[] = []
  const found = await findClaudeSwitchSessions({
    owner: { kind: 'local' },
    target: { runtime: 'host' },
    fromAccountId: 'acct-a',
    toAccountId: 'acct-b',
    host: accountsState('acct-b'),
    onStranded: (sessions) => {
      stranded.push(...sessions.map((session) => session.ptyId))
    }
  })

  expect(found.onAccount.map((session) => session.ptyId)).toEqual([OWN_PTY])
  expect(found.cantMove).toEqual([
    {
      ptyId: SHARED_PTY,
      worktreeId: WORKTREE_ID,
      tabId: SHARED_TAB,
      leafId: SHARED_LEAF,
      reason: 'no-session'
    }
  ])
  expect(stranded).toEqual([])

  await handleRunningClaudeSessionsAfterSwitch({
    owner: { kind: 'local' },
    target: { runtime: 'host' },
    before: { state: accountsState('acct-a'), accountId: 'acct-a' },
    after: { state: accountsState('acct-b'), accountId: 'acct-b' }
  })

  expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ [OWN_PTY]: 'claude' })
})
