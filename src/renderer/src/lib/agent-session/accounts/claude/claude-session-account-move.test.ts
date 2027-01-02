import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  buildCustomCliLaunchConfig,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import { savedLaunchConfigOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { classifyPaneLocalIdleState } from '@/lib/provider-accounts/account-switch-smart-sessions'
import { buildPaneAccountRestartStartup } from '../agent-account-restart-startup'
import { findClaudeSwitchSessions } from './claude-session-account-move'

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: async () => ({ foregroundProcess: 'claude' })
}))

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
const host: ClaudeRateLimitAccountsState = {
  accounts: managed.map((m) => ({
    id: m.id,
    email: m.email,
    authMethod: m.authMethod,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    lastAuthenticatedAt: m.lastAuthenticatedAt,
    home: m.managedAuthPath
  })),
  activeAccountId: 'acct-b',
  activeAccountIdsByRuntime: { host: 'acct-b', wsl: {} }
}
const leaf = (n: string) => `11111111-1111-4111-8111-1111111111${n}`
const sess = (id: string, onA = false): AgentProviderSessionMetadata => ({
  key: 'session_id',
  id,
  ...(onA ? { transcriptPath: `/tmp/claude-acct-a/projects/repo/${id}.jsonl` } : {})
})

it('excludes shared Claude viewers from switch moves and stranded notices while keeping saved-fallback refusal and shared Codex resume', async () => {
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

  const stranded: string[] = []
  const found = await findClaudeSwitchSessions({
    owner: { kind: 'local' },
    target: { runtime: 'host' },
    fromAccountId: 'acct-a',
    toAccountId: 'acct-b',
    host,
    onStranded: (rows) => stranded.push(...rows.map((r) => r.ptyId))
  })
  expect(found.onAccount.map((r) => r.ptyId)).toEqual(['pty-own'])
  expect(found.cantMove.map(({ ptyId, reason }) => [ptyId, reason])).toEqual([
    ['pty-shared', 'no-session'],
    ['pty-shared-no-path', 'unknown-account'],
    ['pty-shared-empty', 'no-session'],
    ['pty-unresolved', 'unknown-account']
  ])
  expect(stranded).toEqual(['pty-unresolved'])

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

it('moves a custom agent as itself and never one that was started with its own login', async () => {
  const agent = (
    id: string,
    env: Record<string, string> = {},
    command = 'claude'
  ): CustomCliAgentConfig => ({
    id,
    name: id,
    command,
    args: ['--verbose'],
    env,
    hookPreset: 'claude-hooks'
  })
  const started = [
    agent('claude-opus'),
    agent('claude-key', { ANTHROPIC_API_KEY: 'key' }),
    agent('claude-wrapper', {}, 'claude-glm'),
    agent('claude-windows', { anthropic_api_key: 'key' }),
    agent('claude-dismissed', { ANTHROPIC_API_KEY: 'key' })
  ]
  const paneKeyOf = (index: number) => makePaneKey('t1', leaf(`0${index}`))
  useAppStore.setState(useAppStore.getInitialState(), true)
  syncCustomCliProcessConfigs(started)
  try {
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
            ptyId: 'claude-opus',
            title: 'Claude',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      ptyIdsByTabId: { t1: started.map(({ id }) => id) },
      terminalLayoutsByTabId: {
        t1: {
          root: { type: 'leaf', leafId: leaf('00') },
          activeLeafId: leaf('00'),
          expandedLeafId: null,
          ptyIdsByLeafId: Object.fromEntries(started.map(({ id }, i) => [leaf(`0${i}`), id]))
        }
      },
      sleepingAgentSessionsByPaneKey: Object.fromEntries(
        started.map((config, i) => [
          paneKeyOf(i),
          {
            paneKey: paneKeyOf(i),
            worktreeId: 'wt-1',
            agent: 'claude' as const,
            providerSession: sess(config.id, true),
            launchConfig: savedLaunchConfigOf(
              config.id,
              buildCustomCliLaunchConfig(config, 'posix')
            ),
            prompt: '',
            state: 'working' as const,
            capturedAt: 1,
            updatedAt: 1
          }
        ])
      )
    })
    for (const [i, { id }] of started.slice(0, -1).entries()) {
      useAppStore
        .getState()
        .setAgentStatus(
          paneKeyOf(i),
          { state: 'done', prompt: '', agentType: id },
          undefined,
          { updatedAt: 2 },
          { tabId: 't1', worktreeId: 'wt-1', connectionId: null },
          { providerSession: sess(id, true) }
        )
    }
    // Their logins left Settings, but the running agents still use them.
    syncCustomCliProcessConfigs(started.map(({ id }) => agent(id)))
    const found = await findClaudeSwitchSessions({
      owner: { kind: 'local' },
      target: { runtime: 'host' },
      fromAccountId: 'acct-a',
      toAccountId: 'acct-b',
      host
    })
    expect(found.onAccount.map(({ ptyId }) => ptyId)).toEqual(['claude-opus'])
    expect(found.cantMove).toEqual([])
    expect(classifyPaneLocalIdleState(useAppStore.getState(), 'claude', paneKeyOf(0))).toBe('idle')
    const startup = buildPaneAccountRestartStartup('claude', {
      tabId: 't1',
      leafId: leaf('00'),
      worktreeId: 'wt-1',
      shellOverride: '/bin/zsh'
    })
    expect(startup?.command).toBe("claude '--verbose' '--resume' 'claude-opus'")
    expect(startup?.env).toMatchObject({ ORCA_CUSTOM_CLI_AGENT_ID: 'claude-opus' })
  } finally {
    syncCustomCliProcessConfigs([])
  }
})

it('recognizes a custom Claude agent by its status harness after its hook preset changes to none', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  syncCustomCliProcessConfigs([
    {
      id: 'my-claude',
      name: 'My Claude',
      command: 'claude',
      args: ['--verbose'],
      hookPreset: 'none'
    },
    {
      id: 'claude-gateway',
      name: 'Claude gateway',
      command: 'claude',
      args: [],
      env: { ANTHROPIC_AUTH_TOKEN: 'gateway-token' },
      hookPreset: 'none'
    },
    { id: 'claude-wrapper', name: 'Wrapper', command: 'claude-glm', args: [], hookPreset: 'none' }
  ])
  try {
    const harnessKey = makePaneKey('t1', leaf('01'))
    const noHarnessKey = makePaneKey('t1', leaf('02'))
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
            ptyId: 'pty-custom',
            title: 'Claude',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      ptyIdsByTabId: { t1: ['pty-custom', 'pty-no-harness', 'pty-gateway', 'pty-wrapper'] },
      terminalLayoutsByTabId: {
        t1: {
          root: { type: 'leaf', leafId: leaf('01') },
          activeLeafId: leaf('01'),
          expandedLeafId: null,
          ptyIdsByLeafId: {
            [leaf('01')]: 'pty-custom',
            [leaf('02')]: 'pty-no-harness',
            [leaf('03')]: 'pty-gateway',
            [leaf('04')]: 'pty-wrapper'
          }
        }
      }
    })
    useAppStore
      .getState()
      .setAgentStatus(
        harnessKey,
        { state: 'done', prompt: '', agentType: 'my-claude', harness: 'claude' },
        undefined,
        { updatedAt: 2 },
        { tabId: 't1', worktreeId: 'wt-1', connectionId: null },
        { providerSession: sess('s-custom', true) }
      )
    useAppStore
      .getState()
      .setAgentStatus(
        noHarnessKey,
        { state: 'done', prompt: '', agentType: 'my-claude' },
        undefined,
        { updatedAt: 2 },
        { tabId: 't1', worktreeId: 'wt-1', connectionId: null },
        { providerSession: sess('s-no-harness', true) }
      )
    for (const [leafNumber, agentType] of [
      ['03', 'claude-gateway'],
      ['04', 'claude-wrapper']
    ] as const) {
      useAppStore
        .getState()
        .setAgentStatus(
          makePaneKey('t1', leaf(leafNumber)),
          { state: 'done', prompt: '', agentType, harness: 'claude' },
          undefined,
          { updatedAt: 2 },
          { tabId: 't1', worktreeId: 'wt-1', connectionId: null },
          { providerSession: sess(agentType, true) }
        )
    }
    // Terminals that outlived the app may have no saved launch left, so only their rows name the agent.
    useAppStore.setState({ sleepingAgentSessionsByPaneKey: {} })
    expect(classifyPaneLocalIdleState(useAppStore.getState(), 'claude', harnessKey)).toBe('idle')
    expect(classifyPaneLocalIdleState(useAppStore.getState(), 'claude', noHarnessKey)).toBe(
      'uncertain'
    )
    const startup = buildPaneAccountRestartStartup('claude', {
      tabId: 't1',
      leafId: leaf('01'),
      worktreeId: 'wt-1',
      shellOverride: '/bin/zsh'
    })
    expect(startup?.command).toBe("claude '--verbose' '--resume' 's-custom'")
    expect(startup?.env).toMatchObject({ ORCA_CUSTOM_CLI_AGENT_ID: 'my-claude' })
    const found = await findClaudeSwitchSessions({
      owner: { kind: 'local' },
      target: { runtime: 'host' },
      fromAccountId: 'acct-a',
      toAccountId: 'acct-b',
      host
    })
    expect(found.onAccount.map(({ ptyId }) => ptyId)).toEqual(['pty-custom'])
    expect(found.cantMove).toEqual([])
  } finally {
    syncCustomCliProcessConfigs([])
  }
})
