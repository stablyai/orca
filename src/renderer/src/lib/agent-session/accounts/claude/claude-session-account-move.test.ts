import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import { buildPaneAccountRestartStartup } from '../agent-account-restart-startup'
function makeManagedAccount(
  id: string,
  email: string,
  managedAuthPath: string
): ClaudeManagedAccount {
  return {
    id,
    email,
    managedAuthPath,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

const managed: ClaudeManagedAccount[] = [
  makeManagedAccount('acct-a', 'a@example.test', '/tmp/claude-acct-a'),
  makeManagedAccount('acct-b', 'b@example.test', '/tmp/claude-acct-b')
]
const leaf = (n: string) => `11111111-1111-4111-8111-1111111111${n}`
const sess = (id: string, onA = false): AgentProviderSessionMetadata => ({
  key: 'session_id',
  id,
  ...(onA ? { transcriptPath: `/tmp/claude-acct-a/projects/repo/${id}.jsonl` } : {})
})

it('refuses shared Claude viewer restarts even with saved history and allows shared Codex resume', () => {
  const specs = [
    { n: '01', ptyId: 'pty-shared', shared: true, session: sess('s-shared', true) },
    { n: '02', ptyId: 'pty-shared-no-path', shared: true, session: sess('s-np') },
    { n: '03', ptyId: 'pty-shared-empty', shared: true },
    { n: '04', ptyId: 'pty-own', session: sess('s-own', true) },
    { n: '05', ptyId: 'pty-unresolved', session: sess('s-unresolved') },
    { n: '06', ptyId: 'pty-codex', agent: 'codex' as const, shared: true, session: sess('s-codex') }
  ]
  useAppStore.setState(useAppStore.getInitialState(), true)
  const { setAgentStatus } = useAppStore.getState()
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/tmp'),
      agentStatusHooksEnabled: true,
      claudeManagedAccounts: managed
    },
    tabsByWorktree: {
      'wt-1': [
        {
          id: 't1',
          worktreeId: 'wt-1',
          ptyId: 'pty-shared',
          title: 'Claude',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    ptyIdsByTabId: { t1: specs.map((s) => s.ptyId) },
    terminalLayoutsByTabId: {
      t1: {
        root: { type: 'leaf', leafId: leaf('01') },
        activeLeafId: leaf('01'),
        expandedLeafId: null,
        ptyIdsByLeafId: Object.fromEntries(specs.map((s) => [leaf(s.n), s.ptyId]))
      }
    }
  })
  for (const s of specs) {
    setAgentStatus(
      makePaneKey('t1', leaf(s.n)),
      { state: 'done', prompt: '', agentType: s.agent ?? 'claude' },
      undefined,
      { updatedAt: 1 },
      { tabId: 't1', worktreeId: 'wt-1', connectionId: null },
      {
        ...(s.session && { providerSession: s.session }),
        ...(s.shared && { executionHost: 'shared' })
      }
    )
  }

  const startup = (agent: 'claude' | 'codex', n: string) =>
    buildPaneAccountRestartStartup(agent, { tabId: 't1', leafId: leaf(n), worktreeId: 'wt-1' })
  expect(startup('claude', '01')).toBeNull()
  expect(startup('codex', '06')?.resumeProviderSession?.id).toBe('s-codex')

  const savedPaneKey = makePaneKey('t1', leaf('03'))
  useAppStore.setState({
    sleepingAgentSessionsByPaneKey: {
      [savedPaneKey]: {
        paneKey: savedPaneKey,
        worktreeId: 'wt-1',
        agent: 'claude',
        providerSession: sess('s-saved', true),
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  })
  expect(startup('claude', '03')).toBeNull()
})
