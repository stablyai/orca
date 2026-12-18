import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import { initDataPath } from '../../../../persistence/loading-store/user-data-path'
import { isLocalBotHomeDirectory } from '../../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { computeAgentLaunchFingerprint } from '../../../../../shared/agent-launch/contracts/agent-launch-operation'
import { composeWorktreeId } from '../../../../../shared/worktree/id'
import { agentSessionRecordFixture } from '../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { portableRewindContextId } from '../../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  AgentLaunch,
  type AgentLaunchParams
} from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import { codexProviderProbeCwd } from '../../../../codex/structured/session-lifecycle/codex-provider-session-rename'
import { manageCodexSessionMcp } from '../../../../codex/structured/session-lifecycle/codex-session-mcp'
import { resolveHiddenProbeCwd } from '../../../../lib/hidden-probe-cwd'
import {
  agentSessionOperationDirectory,
  resolveAgentSessionLaunchDirectory
} from '../../../agent-session/launch/agent-session-launch-directory'
import { chatWorkspacePathResolver } from '../../../agent-session/launch/chat-workspace-directory'
import { git } from '../../../workspaces/task-folder/project-worktree-companion.test-fixture'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../../construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'

describe('workspace-relative chat launches', () => {
  const launch = (chatCwd: string) =>
    AgentLaunch.parse({
      target: { kind: 'existing', worktree: 'id:repo::wt' },
      agent: 'codex',
      surface: 'chat',
      chatCwd
    })

  async function workspace(options?: { supportUnknown?: boolean; botHome?: boolean }) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-chat-cwd-')))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const root = join(dir, 'repo')
    const api = join(root, 'services', 'api')
    const sibling = join(dir, 'repo-other')
    await mkdir(api, { recursive: true })
    await mkdir(sibling)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the workspace catalog and support probe are external to launch admission.
    const runtime = {
      requireStore: () => ({
        getSettings: () => ({}),
        getBots: () => (options?.botHome ? [{ folderWorkspaceId: 'bot' }] : [])
      }),
      showTerminalWorkspaceLaunchScope: async () => ({
        id: options?.botHome ? 'folder:bot' : 'repo::wt',
        path: root,
        connectionId: null
      }),
      getStructuredAgentSessionCreateSupport: async () => {
        if (options?.supportUnknown) {
          throw new Error('probe failed')
        }
        return { supported: true }
      }
    } as unknown as OrcaRuntimeService
    return { root, api, sibling, runtime }
  }

  it('refuses escapes and non-directories before starting a chat or terminal', async () => {
    const { root, api, sibling, runtime } = await workspace()
    await symlink(sibling, join(root, 'escape'), 'junction')
    await writeFile(join(root, 'file'), '')
    for (const path of [
      api,
      'C:\\repo',
      'C:repo',
      '\\\\server\\share',
      'services/../services',
      '..\\repo-other',
      'escape',
      'file',
      'missing'
    ]) {
      await expect(resolveUnlaunchedIntent(launch(path), runtime, null)).rejects.toMatchObject({
        code: 'agent_launch_surface_unavailable'
      })
    }
  })

  it('refuses to resume through a redirected pin, even inside the workspace', async () => {
    const { root, api, sibling, runtime } = await workspace()
    const { intent, decidedMode } = await resolveUnlaunchedIntent(
      launch('services/api'),
      runtime,
      null
    )
    expect(decidedMode.mode).toBe('structured')
    expect(intent.chatCwd).toBe(api)
    const record = { ...agentSessionRecordFixture(), launchDirectory: intent.chatCwd }
    const resume = () =>
      resolveAgentSessionLaunchDirectory(
        {
          resolveWorkspacePath: async () => root,
          store: { pinLaunchDirectory: async () => record }
        },
        record
      )
    await expect(resume()).resolves.toBe(api)
    const web = join(root, 'web')
    await mkdir(web)
    for (const destination of [sibling, web]) {
      await rm(api, { recursive: true })
      await symlink(destination, api, 'junction')
      await expect(resume()).rejects.toMatchObject({ reason: 'launchFolderMissing' })
    }
  })

  it('rechecks cold probes and resumed chats against the saved local workspace during a scan failure', async () => {
    const { root, api, sibling } = await workspace()
    const folder = storeFolderWorkspace({
      id: 'parent',
      projectGroupId: 'g',
      folderPath: root,
      executionHostId: 'local'
    })
    const catalog = partialRuntimeStore({ getFolderWorkspaces: () => [folder] })
    let failure = 'selector_not_found'
    const resolveWorkspacePath = chatWorkspacePathResolver(
      () => catalog,
      async () => {
        throw new Error(failure)
      }
    )
    const fixture = agentSessionRecordFixture()
    const record = {
      ...fixture,
      location: {
        ...fixture.location,
        workspaceKind: 'folder' as const,
        workspaceId: 'folder:parent'
      },
      launchDirectory: api
    }
    const probe = () =>
      codexProviderProbeCwd(record, {
        resolveWorkspacePath,
        resolveLaunchArgs: () => []
      })
    await expect(probe()).resolves.toEqual({ cwd: api, workspaceCwd: api })
    failure = 'selector_ambiguous'
    await expect(probe()).rejects.toThrow('selector_ambiguous')
    failure = 'worktree_execution_host_unresolved'
    await expect(probe()).rejects.toThrow('worktree_execution_host_unresolved')
    failure = 'catalog unavailable'
    await expect(probe()).resolves.toEqual({ cwd: api, workspaceCwd: api })
    const resume = (source = record) =>
      resolveAgentSessionLaunchDirectory(
        { resolveWorkspacePath, store: { pinLaunchDirectory: async () => record } },
        source
      )
    await expect(resume()).resolves.toBe(api)
    await expect(resume({ ...record, providerHandleChain: [] })).rejects.toThrow(
      'catalog unavailable'
    )
    const rewound = {
      ...record,
      providerHandleChain: [],
      providerContextBoundary: {
        operationId: portableRewindContextId('rewind'),
        afterFence: record.lease.runtimeFence,
        clearedAt: 1000
      }
    }
    await expect(resume(rewound)).resolves.toBe(api)
    failure = 'selector_not_found'
    folder.executionHostId = 'ssh:elsewhere'
    await expect(probe()).rejects.toThrow('selector_not_found')
    await expect(resume()).rejects.toThrow('selector_not_found')
    folder.executionHostId = 'local'
    await rm(api, { recursive: true })
    await symlink(sibling, api, 'junction')
    await expect(probe()).resolves.toEqual({ cwd: resolveHiddenProbeCwd(), workspaceCwd: null })
    await expect(resume()).rejects.toMatchObject({ reason: 'launchFolderMissing' })
    await expect(resume(rewound)).rejects.toMatchObject({ reason: 'launchFolderMissing' })
  })

  it('requires Git ownership to recover a pinned fork without worktree metadata', async () => {
    const { root, api, sibling } = await workspace()
    git(root, 'init')
    git(root, 'commit', '--allow-empty', '-m', 'initial')
    git(root, 'worktree', 'add', '--detach', sibling)
    const catalog = partialRuntimeStore({
      getRepos: () => [{ id: 'r', path: root, displayName: 'r', badgeColor: '', addedAt: 0 }]
    })
    const resolveWorkspacePath = chatWorkspacePathResolver(
      () => catalog,
      async () => {
        throw new Error('catalog unavailable')
      }
    )
    const record = agentSessionRecordFixture()
    const fork = (checkout: string, pin: string) =>
      agentSessionOperationDirectory(
        { resolveWorkspacePath },
        {
          location: { ...record.location, workspaceId: composeWorktreeId('r', checkout) },
          launchDirectory: pin
        }
      )
    await expect(fork(root, api)).resolves.toBe(api)
    await expect(fork(sibling, sibling)).resolves.toBe(sibling)
    await expect(fork(sibling, api)).resolves.toBeNull()
    await rm(join(sibling, '.git'))
    git(sibling, 'init')
    await expect(fork(sibling, sibling)).rejects.toThrow('catalog unavailable')
  })

  it('checks a folder pin against its own workspace even when it looks like a bot home', async () => {
    const { root, sibling, runtime } = await workspace()
    const previous = getAppEnvironment()
    onTestFinished(() => {
      setAppEnvironment(previous)
      initDataPath()
    })
    setAppEnvironment({ ...previous, getPath: () => root })
    initDataPath()
    const home = join(root, 'bots', 'example')
    await mkdir(home, { recursive: true })
    const { intent } = await resolveUnlaunchedIntent(launch('bots/example'), runtime, null)
    expect(intent.chatCwd).toBe(home)
    expect(isLocalBotHomeDirectory(home)).toBe(true)
    const fixture = agentSessionRecordFixture()
    const record = {
      ...fixture,
      location: {
        ...fixture.location,
        workspaceId: 'folder:parent',
        workspaceKind: 'folder' as const
      },
      launchDirectory: home
    }
    const deps = {
      resolveWorkspacePath: async () => root,
      store: { pinLaunchDirectory: async () => record },
      resolveLaunchArgs: () => []
    }
    const bot = { ...record, location: { ...record.location, workspaceId: 'folder:bot' } }
    await expect(
      resolveAgentSessionLaunchDirectory({ ...deps, resolveWorkspacePath: async () => home }, bot)
    ).resolves.toBe(home)
    await rm(home, { recursive: true })
    const missing = {
      ...deps,
      resolveWorkspacePath: async () => {
        throw new Error(`folder_workspace_path_missing:${home}`)
      }
    }
    await expect(resolveAgentSessionLaunchDirectory(missing, bot)).rejects.toMatchObject({
      reason: 'launchFolderMissing'
    })
    await symlink(sibling, home, 'junction')
    await expect(resolveAgentSessionLaunchDirectory(deps, record)).rejects.toMatchObject({
      reason: 'launchFolderMissing'
    })
    await expect(codexProviderProbeCwd(record, deps)).resolves.toEqual({
      cwd: resolveHiddenProbeCwd(),
      workspaceCwd: null
    })
  })

  it('keeps a registered bot in the folder that supplies its identity', async () => {
    const { root, runtime } = await workspace({ botHome: true })
    await expect(resolveUnlaunchedIntent(launch('.'), runtime, null)).resolves.toMatchObject({
      intent: { chatCwd: root }
    })
    await expect(
      resolveUnlaunchedIntent(launch('services/api'), runtime, null)
    ).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable'
    })
  })

  it('permits account-only Codex MCP writes during lookup failures only for pinned chats', async () => {
    const { api } = await workspace()
    const unpinned = agentSessionRecordFixture()
    unpinned.provider = 'codex'
    unpinned.accountHome = { variable: 'CODEX_HOME', path: join(api, '.codex') }
    const record = { ...unpinned, launchDirectory: api }
    const offline = new Error('folder_workspace_path_unavailable:/remote/feature')
    const deps = {
      resolveWorkspacePath: async () => {
        throw offline
      },
      resolveCommand: () => ({ command: join(api, 'codex'), prefixArgs: [] }),
      resolveLaunchArgs: () => []
    }
    await expect(codexProviderProbeCwd(record, deps)).rejects.toBe(offline)
    await expect(codexProviderProbeCwd(record, deps, { workspaceOptional: true })).resolves.toEqual(
      {
        cwd: resolveHiddenProbeCwd(),
        workspaceCwd: null
      }
    )

    const manage = manageCodexSessionMcp(new Map(), () => deps)
    await expect(
      manage(unpinned, { action: 'toggle', server: 'docs', enabled: false })
    ).rejects.toBe(offline)
  })

  it('keeps different folders distinct when retrying a launch in the same workspace', () => {
    expect(computeAgentLaunchFingerprint(launch('services/api'))).not.toEqual(
      computeAgentLaunchFingerprint(launch('web'))
    )
  })

  it('never downgrades a scoped chat to a terminal when the support probe fails', async () => {
    const { runtime } = await workspace({ supportUnknown: true })
    await expect(
      resolveUnlaunchedIntent(launch('services/api'), runtime, null)
    ).rejects.toMatchObject({
      code: 'agent_launch_surface_unavailable'
    })
  })
})

function resolveWithDisabled(disabledTuiAgents: string[], params: Partial<AgentLaunchParams>) {
  const showTerminalWorkspaceLaunchScope = vi.fn(async () => {
    throw new Error('workspace_resolved')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolution reads only these members before the stubbed workspace lookup throws.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({ disabledTuiAgents }) }),
    showTerminalWorkspaceLaunchScope
  } as unknown as OrcaRuntimeService
  const resolved = resolveUnlaunchedIntent(
    { agent: 'opencode', target: { kind: 'existing', worktree: 'id:wt' }, ...params },
    runtime,
    null
  )
  return { resolved, showTerminalWorkspaceLaunchScope }
}

describe('resolveUnlaunchedIntent', () => {
  it.each(['chat', 'terminal'] as const)(
    'refuses a disabled agent on the %s surface before resolving its workspace',
    async (surface) => {
      const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(['opencode'], {
        surface
      })
      await expect(resolved).rejects.toMatchObject({
        code: 'agent_unconfigured',
        message: 'Agent opencode is disabled. Choose an enabled agent.'
      })
      expect(showTerminalWorkspaceLaunchScope).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['an enabled agent', ['codex'], { surface: 'chat' as const }],
    [
      'a prompt for a terminal a disabled agent already runs',
      ['opencode'],
      { reuseTerminal: { handle: 'term-1' } }
    ]
  ])('resolves %s', async (_, disabled, params) => {
    const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(disabled, params)
    await expect(resolved).rejects.toThrow('workspace_resolved')
    expect(showTerminalWorkspaceLaunchScope).toHaveBeenCalledOnce()
  })

  describe('reusing a terminal that shows no agent yet', () => {
    function resolveReuse(launchStarting: boolean) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse resolution reads only these members.
      const runtime = {
        showTerminalWorkspaceLaunchScope: async () => ({
          id: 'wt',
          path: '/wt',
          connectionId: null
        }),
        showTerminal: async () => ({ worktreeId: 'wt' }),
        isTerminalLaunchStarting: (handle: string, agent: string) =>
          launchStarting && handle === 'term-1' && agent === 'antigravity',
        isTerminalRunningAgent: async () => false
      } as unknown as OrcaRuntimeService
      return resolveUnlaunchedIntent(
        {
          agent: 'antigravity',
          target: { kind: 'existing', worktree: 'id:wt' },
          reuseTerminal: { handle: 'term-1' }
        },
        runtime,
        null
      )
    }

    it("passes while Orca's launch of the agent is still starting", async () => {
      await expect(resolveReuse(true)).resolves.toMatchObject({
        intent: { reuseTerminal: { handle: 'term-1' } }
      })
    })

    it('refuses once no launch is starting', async () => {
      await expect(resolveReuse(false)).rejects.toThrow('agent_launch_terminal_not_running_agent')
    })
  })
})
