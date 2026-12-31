import { pinClaudeResume } from './claude-kept-resume'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { checkNamedPane, checkProfile, checkRows } from './claude-resume-profile.test-fixture'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { prepareSavedPtyResume } from './spawn-resume'
import { createDaemonPtyEnvironment } from '../../../daemon/pty-subprocess/spawn-environment'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import { prepareRuntimePtySpawn } from '../runtime/spawn-preflight'
import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildAgentDraftLaunchPlan,
  buildAgentStartupPlan
} from '#shared/agent-launch/startup/tui-agent-startup'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../../providers/shell-launch/windows/shell-args'
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { dispatchPtySpawn } from './spawn-dispatch'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { TerminalSpawnInputs } from '../../../runtime/terminal/launch/terminal-spawn-inputs'
import { AttachedWindowPublishers } from '../../../runtime/session-graph/attached-window-publishers'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'

const realProvider = getLocalPtyProvider()

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: 'claude --dangerously-skip-permissions',
    cwd: undefined,
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: null,
    sessionId: undefined,
    spawnIntent: undefined,
    store: undefined,
    claudeAuth: null,
    ...overrides
  })

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  stubPlatform(originalPlatform)
  setLocalPtyProvider(realProvider)
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [FLOATING_TERMINAL_WORKTREE_ID, true, false],
  ['repo::/worktree', true, true],
  ['folder:/workspace', true, true],
  ['repo::/worktree', false, false]
])(
  'isolates shell history for %s with the setting %s: %s',
  async (worktreeId, setting, expected) => {
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, worktreeId },
      launchCommand: undefined,
      historyIsolationEnabled: setting
    })
    expect(spawnOptions.historyIsolationEnabled).toBe(expected)
  }
)

describe('a team that blocks full access', () => {
  it('starts no agent with it, even when the rule arrives while the launch is prepared', async () => {
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)
    const launch = assemble()
    const goose = assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' }
    })
    blocked = true
    expect((await launch).spawnOptions.command).toBe('claude')
    const { env, spawnOptions } = await goose
    expect(env).toMatchObject({ KEEP: '1' })
    expect(env).not.toHaveProperty('GOOSE_MODE')
    expect(spawnOptions.env).toBe(env)
  })

  it.each([
    ['auto', true],
    ['approve', false]
  ])('drops an inherited GOOSE_MODE=%s: %s', async (mode, dropped) => {
    vi.stubEnv('GOOSE_MODE', mode)
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose'
    })
    expect(spawnOptions.envToDelete?.includes('GOOSE_MODE')).toBe(dropped)
  })
})

describe('Windows launch env in WSL terminals', () => {
  function makeProjectStore(envVars: Record<string, string>) {
    const project: Project = {
      id: 'proj_wsl',
      displayName: 'WSL Project',
      badgeColor: '#3b82f6',
      sourceRepoIds: ['repo-wsl'],
      members: [{ id: 'm1', displayName: 'wsl', kind: 'git', repoId: 'repo-wsl' }],
      config: { envVars },
      createdAt: 1,
      updatedAt: 1
    }
    const setup: ProjectHostSetup = {
      id: 'setup-wsl',
      projectId: 'proj_wsl',
      repoId: 'repo-wsl',
      hostId: 'local',
      displayName: 'wsl',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo',
      setupState: 'ready',
      setupMethod: 'legacy-repo',
      createdAt: 1,
      updatedAt: 1
    }
    return {
      getRepo: () => undefined,
      getProjects: () => [project],
      getProjectHostSetups: () => [setup]
    }
  }

  async function dispatchInWsl(options: {
    launchAgent?: 'goose' | 'claude' | 'claude-agent-teams'
    launchCommand?: string
    requestedEnv: Record<string, string>
    hostEnv?: Record<string, string>
    launchConfig?: SleepingAgentLaunchConfig
    projectEnvVars?: Record<string, string>
    attachOnlyView?: true
    sessionId?: string
    beforeDispatch?: () => void
  }) {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    let spawned: PtySpawnOptions | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatchPtySpawn reaches only spawn on this provider.
    const provider = {
      spawn: async (spawnOptions: PtySpawnOptions) => {
        spawned = spawnOptions
        return { id: options.sessionId ?? 'pty-wsl-1', releaseUsersRecorded: true }
      }
    } as unknown as IPtyProvider
    setLocalPtyProvider(provider)
    const worktreeId = options.projectEnvVars ? 'repo-wsl::/worktree' : undefined
    const args = {
      cols: 80,
      rows: 24,
      worktreeId,
      launchAgent: options.launchAgent,
      env: options.requestedEnv,
      ...(options.launchConfig ? { launchConfig: options.launchConfig } : {}),
      ...(options.attachOnlyView ? { attachOnlyView: true } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {})
    }
    const assembled = await assemble({
      args,
      env: { ...options.requestedEnv, ...options.hostEnv },
      launchCommand: options.launchCommand,
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu',
      sessionId: options.sessionId,
      store: options.projectEnvVars
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveTerminalProjectEnv reads only these three store methods.
          (makeProjectStore(options.projectEnvVars) as unknown as Parameters<
            typeof assemblePtySpawnLaunchOptions
          >[0]['store'])
        : undefined
    })
    options.beforeDispatch?.()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatchPtySpawn reads only trustedTerminalHandleEnv from deps here.
    const deps = { trustedTerminalHandleEnv: new Set() } as unknown as PtyRuntimeControllerDeps
    const state = createRuntimePtySpawnState(deps, args)
    state.expectedWslDistro = 'Ubuntu'
    state.spawnOptions = assembled.spawnOptions
    state.applyTeamRules = assembled.applyTeamRules
    await dispatchPtySpawn({
      state,
      prepare: async () => {},
      commit: async () => {
        throw new Error('unused')
      },
      facts: () => ({
        sessionId: options.sessionId,
        paneKey: null,
        launchConfig: options.launchConfig,
        attachOnlyView: options.attachOnlyView
      })
    })
    return { assembled, spawned: spawned! }
  }

  it('forwards only valid, allowed, non-ORCA requested variables and leaves shared env untouched', async () => {
    vi.stubEnv('WSLENV', 'KEEP/p')
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)

    const inputs = new TerminalSpawnInputs(
      {
        getWorkspaceSession: () => null,
        getAuthoritativeWindowId: () => null,
        getGroupGridSizes: () => ({}),
        getSingleGroupGridSize: () => undefined,
        readAgentHookEnv: () => ({ ORCA_AGENT_HOOK_OPENCODE_TUI: '1' }),
        readHostAccountEnv: () => ({})
      },
      new AttachedWindowPublishers()
    )
    const folderWorkspace: FolderWorkspace = {
      id: 'folder:/workspace',
      projectGroupId: 'grp-1',
      name: 'proj',
      folderPath: 'C:\\Users\\me\\proj',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
    const splitRequestedEnv = inputs.splitEnv(
      {
        id: 'folder:/workspace',
        path: 'C:\\Users\\me\\proj',
        connectionId: null,
        repo: null,
        folderWorkspace
      },
      {
        GOOSE_MODE: 'auto',
        'X:HOST_SECRET': 'x',
        PATH: 'C:\\Windows',
        API_KEY: 'secret'
      }
    )

    const { assembled, spawned } = await dispatchInWsl({
      launchAgent: 'goose',
      launchCommand: 'goose',
      requestedEnv: splitRequestedEnv,
      hostEnv: { HOST_SECRET: 'host-only' },
      beforeDispatch: () => {
        blocked = true
      }
    })

    expect(spawned.env).toMatchObject({
      API_KEY: 'secret',
      HOST_SECRET: 'host-only',
      WSLENV: 'KEEP/p:API_KEY/u'
    })
    expect(spawned.env).not.toHaveProperty('GOOSE_MODE')
    expect(spawned.env).not.toBe(assembled.env)
    expect(assembled.env).not.toHaveProperty('WSLENV')
  })

  it('does not mutate shared env on attach-only views', async () => {
    vi.stubEnv('WSLENV', '')
    const { assembled, spawned } = await dispatchInWsl({
      requestedEnv: { API_KEY: 'secret' },
      attachOnlyView: true,
      sessionId: 'pty-existing'
    })

    expect(spawned).toEqual({ cols: 80, rows: 24, sessionId: 'pty-existing', attachOnly: true })
    expect(assembled.env).not.toHaveProperty('WSLENV')
  })

  it('keeps project TMP, TEMP and WSL_UTF8 forwarding while excluding launch-only host vars', async () => {
    vi.stubEnv('WSLENV', '')

    const { spawned } = await dispatchInWsl({
      launchAgent: 'goose',
      launchCommand: 'goose',
      requestedEnv: { API_KEY: 'k', PATH: 'C:\\Windows' },
      projectEnvVars: {
        TMP: '/project-tmp',
        TEMP: '/project-temp',
        WSL_UTF8: '1',
        PROJECT_VAR: 'yes',
        WSLENV: 'IGNORED'
      }
    })

    const wslenvTokens = spawned.env?.WSLENV?.split(':') ?? []
    expect(wslenvTokens).toEqual(
      expect.arrayContaining(['TMP', 'TEMP', 'WSL_UTF8', 'PROJECT_VAR', 'API_KEY/u'])
    )
    expect(wslenvTokens).not.toContain('PATH/u')
    expect(wslenvTokens).not.toContain('WSLENV')
  })

  it('handles Claude DISABLE_AUTOUPDATER across real startup/resume plans, user settings, project settings and raw launches', async () => {
    vi.stubEnv('WSLENV', '')

    // 1. Suppressed first start with no user or project DISABLE_AUTOUPDATER: Orca's 1 does not cross.
    const unsetPlan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform: 'linux',
      suppressStartupUpdatePrompt: true,
      agentEnv: { ANTHROPIC_API_KEY: 'k' }
    })!
    const unsetRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: unsetPlan.launchCommand,
      requestedEnv: unsetPlan.env!,
      launchConfig: unsetPlan.launchConfig
    })
    expect(unsetRun.spawned.env?.WSLENV).toBe('ANTHROPIC_API_KEY/u')

    // 2. Person's own "1" arrives.
    const userOnePlan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform: 'linux',
      suppressStartupUpdatePrompt: true,
      agentEnv: { DISABLE_AUTOUPDATER: '1', ANTHROPIC_API_KEY: 'k' }
    })!
    const userOneRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: userOnePlan.launchCommand,
      requestedEnv: userOnePlan.env!,
      launchConfig: userOnePlan.launchConfig
    })
    expect(userOneRun.spawned.env?.WSLENV).toBe('DISABLE_AUTOUPDATER/u:ANTHROPIC_API_KEY/u')
    expect(userOneRun.spawned.env?.DISABLE_AUTOUPDATER).toBe('1')

    // 3. Person's own "0" on first start and resume arrives as nothing, never as "1".
    const userZeroPlan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: '',
      allowEmptyPromptLaunch: true,
      cmdOverrides: {},
      platform: 'linux',
      suppressStartupUpdatePrompt: true,
      agentEnv: { DISABLE_AUTOUPDATER: '0', ANTHROPIC_API_KEY: 'k' }
    })!
    const userZeroRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: userZeroPlan.launchCommand,
      requestedEnv: userZeroPlan.env!,
      launchConfig: userZeroPlan.launchConfig
    })
    expect(userZeroRun.spawned.env?.WSLENV).toBe('ANTHROPIC_API_KEY/u')

    const resumeZeroPlan = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'sess-1' },
      cmdOverrides: {},
      platform: 'linux',
      agentEnv: { DISABLE_AUTOUPDATER: '0', ANTHROPIC_API_KEY: 'k' }
    })!
    const resumeZeroRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: resumeZeroPlan.launchCommand,
      requestedEnv: resumeZeroPlan.env!,
      launchConfig: resumeZeroPlan.launchConfig
    })
    expect(resumeZeroRun.spawned.env?.WSLENV).toBe('ANTHROPIC_API_KEY/u')

    // 4. Project's "0" arrives as nothing, never as "1".
    const projectZeroRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: unsetPlan.launchCommand,
      requestedEnv: unsetPlan.env!,
      launchConfig: unsetPlan.launchConfig,
      projectEnvVars: { DISABLE_AUTOUPDATER: '0', PROJECT_VAR: 'p' }
    })
    expect(projectZeroRun.spawned.env?.WSLENV?.split(':')).toEqual([
      'PROJECT_VAR',
      'ANTHROPIC_API_KEY/u'
    ])

    // 5. Project's own "1" still crosses through the project path.
    const projectOneRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: unsetPlan.launchCommand,
      requestedEnv: unsetPlan.env!,
      launchConfig: unsetPlan.launchConfig,
      projectEnvVars: { DISABLE_AUTOUPDATER: '1' }
    })
    expect(projectOneRun.spawned.env?.WSLENV?.split(':')).toEqual([
      'DISABLE_AUTOUPDATER',
      'ANTHROPIC_API_KEY/u'
    ])
    expect(projectOneRun.spawned.env?.DISABLE_AUTOUPDATER).toBe('1')

    // 6. Launch with no launchConfig passes DISABLE_AUTOUPDATER as asked.
    const rawRun = await dispatchInWsl({
      launchAgent: 'claude',
      launchCommand: 'claude',
      requestedEnv: { DISABLE_AUTOUPDATER: '1' }
    })
    expect(rawRun.spawned.env?.WSLENV).toBe('DISABLE_AUTOUPDATER/u')

    // 7. claude-agent-teams follows the same rule.
    const teamsRun = await dispatchInWsl({
      launchAgent: 'claude-agent-teams',
      launchCommand: unsetPlan.launchCommand,
      requestedEnv: unsetPlan.env!,
      launchConfig: unsetPlan.launchConfig
    })
    expect(teamsRun.spawned.env?.WSLENV).toBe('ANTHROPIC_API_KEY/u')
  })
})

const hooksOff = { ...getDefaultSettings('home'), agentStatusHooksEnabled: false }

async function draftFolder(name = 'Orca'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-draft-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const userData = join(root, name)
  vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue(userData)
  return userData
}

it.each(['posix', 'powershell', 'cmd'] as const)(
  'keeps the draft reader and user arguments in the %s agent call',
  async (shell) => {
    const platform = shell === 'posix' ? 'linux' : 'win32'
    stubPlatform(platform)
    const userData = await draftFolder(shell === 'powershell' ? "Orca's $data`" : "Orca's ^& data")
    for (const [agent, args] of [
      ['pi', '--model demo'],
      ['omp', '--custom demo'],
      ['omp', '--model demo']
    ] as const) {
      const plan = buildAgentDraftLaunchPlan({
        agent,
        platform,
        shell,
        draft: 'one\ntwo',
        cmdOverrides: {},
        agentArgs: args
      })
      assert(plan)
      const setup =
        shell === 'posix' &&
        createSequencedSetupAgentCommands({
          runnerScriptPath: '/setup.sh',
          startupCommand: plan.launchCommand,
          platform: 'posix'
        })
      const { spawnOptions } = await assemble({
        args: { cols: 80, rows: 24, launchAgent: agent },
        launchCommand: setup ? setup.startupCommand : plan.launchCommand,
        env: { ...plan.env, ...(setup && setup.startupEnv) },
        shellOverride: shell === 'cmd' ? 'cmd.exe' : undefined,
        getSettings: () => hooksOff
      })
      const command = setup
        ? spawnOptions.env?.ORCA_SEQUENCED_STARTUP_COMMAND
        : spawnOptions.command
      if (setup) {
        expect(spawnOptions.command).toBe(setup.startupCommand)
      }
      expect(command).toContain('demo')
      expect(command).not.toContain('one\ntwo')
      expect(command?.match(/--extension/g) ?? []).toHaveLength(
        shell === 'posix' && agent === 'omp' && args === '--model demo' ? 2 : 1
      )
      const path = join(userData, 'pi-terminal-draft', `${agent}-prefill.ts`)
      if (shell === 'powershell') {
        expect(command).toContain(`'${path.replaceAll("'", "''")}'`)
      } else if (shell === 'cmd') {
        expect(command).toContain(`"${path}"`)
      } else {
        expect(command).toContain(join('^& data', 'pi-terminal-draft', `${agent}-prefill.ts`))
      }
    }
  }
)

async function launchPi(launchCommand: string, shellOverride?: string) {
  const { spawnOptions } = await assemble({
    args: { cols: 80, rows: 24, launchAgent: 'pi' },
    launchCommand,
    env: { ORCA_PI_PREFILL: 'draft' },
    shellOverride,
    getSettings: () => hooksOff
  })
  return spawnOptions.command
}

it('leaves an unsupported command alone without writing a reader', async () => {
  const folder = await draftFolder()
  expect(await launchPi('env FOO=bar pi')).toBe('env FOO=bar pi')
  await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('skips the reader when its argument would exceed the cmd limit', async () => {
  stubPlatform('win32')
  const folder = await draftFolder()
  const command = 'pi --model '.padEnd(CMD_EXE_COMMAND_LINE_MAX_CHARS, 'x')
  expect(await launchPi(command, 'cmd.exe')).toBe(command)
  await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves an unchanged reader on disk across launches', async () => {
  const path = join(await draftFolder(), 'pi-terminal-draft', 'pi-prefill.ts')
  await launchPi('pi')
  await utimes(path, 1, 1)
  await launchPi('pi')
  expect((await stat(path)).mtimeMs).toBe(1000)
})

it('keeps a saved Claude resume on the proven account across shell quoting and refuses a lost login before dispatch', async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_)/.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
  const root = mkdtempSync(join(tmpdir(), 'orca kept & quoted-'))
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no chat')
  })
  try {
    const router = getClaudeProfileRouter()!
    const home = accounts.homeA.path
    const id = '00000000-0000-4000-8000-000000000786'
    const providerSession = {
      key: 'session_id' as const,
      id,
      transcriptPath: join(home, 'projects', 'workspace', `${id}.jsonl`)
    }
    for (const account of ['a', 'b']) {
      const folder = router.accountHome(account)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder),
        JSON.stringify({ oauthAccount: { emailAddress: `${account}@example.test` } })
      )
    }
    const pick = (by: 'person' | 'automatic', keep = false) => {
      accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'b',
        wsl: {},
        hostPick: { id: 'b', by, ...(keep ? { keep: true as const } : {}) }
      }
    }
    const resume = async (
      shell: 'cmd' | 'powershell' | 'posix' = 'posix',
      platform: NodeJS.Platform = 'linux',
      forkParentSessionId?: string,
      paste = false,
      pane?: string
    ) => {
      const plan = buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession,
        cmdOverrides: {},
        platform,
        agentHostPlatform: originalPlatform,
        shell
      })!
      const shellOverride =
        platform === 'linux' ? '/bin/bash' : shell === 'posix' ? 'git-bash' : `${shell}.exe`
      const deps = makeRuntimePtySpawnTestDeps(shellOverride)
      deps.prepareClaudeAuth = async () => router.prepareLaunch()
      const ctx = createRuntimePtySpawnState(deps, {
        cols: 80,
        rows: 24,
        launchAgent: 'claude',
        command: paste ? undefined : plan.launchCommand,
        launchConfig: { ...plan.launchConfig, forkParentSessionId },
        env: plan.env,
        resumeProviderSession: providerSession,
        resumeOrigin: 'saved',
        shellOverride,
        ...(pane && { tabId: 'tab', leafId: id })
      })
      await prepareRuntimePtySpawn(ctx)
      stubPlatform(platform)
      try {
        const result = await assemble({
          args: ctx.args,
          launchCommand: ctx.launchCommand,
          env: ctx.env,
          claudeAuth: ctx.claudeAuth,
          shellOverride,
          gitBashAvailable: true
        })
        result.applyTeamRules(result.spawnOptions)
        return result
      } finally {
        stubPlatform(originalPlatform)
      }
    }
    pick('person', true)
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    vi.spyOn(routes, 'manualAccountMovesEnabled').mockImplementation(
      (provider) => provider === 'claude'
    )
    for (const shell of ['cmd', 'powershell', 'posix'] as const) {
      const { spawnOptions } = await resume(shell, 'win32')
      expect(spawnOptions.command).toContain(id)
      stubPlatform('win32')
      const child = createDaemonPtyEnvironment({ ...spawnOptions, sessionId: 'test' })
      stubPlatform(originalPlatform)
      expect(child.ORCA_CLAUDE_RESUME_HOME).toBe(home)
      expect(child.ORCA_CLAUDE_PROFILE_POINTER).toBe(router.pointerPath)
      expect(spawnOptions.command).toContain('ORCA_CLAUDE_RESUME_HOME')
      if (shell === 'cmd') {
        expect(spawnOptions.command).toContain('cmd.exe /d')
      }
      if (shell === 'powershell') {
        expect(spawnOptions.command).toContain('finally')
      }
      expect(spawnOptions.command).not.toContain(home)
    }
    if (originalPlatform === 'linux') {
      const { spawnOptions } = await resume()
      checkProfile(root, spawnOptions, home, accounts.homeB.path)
      const parent = id.replace('786', '781')
      const fork = await resume('posix', 'linux', parent)
      expect(fork.spawnOptions.command).toContain(parent)
      checkProfile(root, fork.spawnOptions, home, accounts.homeB.path)
      checkProfile(
        root,
        { ...spawnOptions, command: spawnOptions.command!.replace(id, parent) },
        home,
        accounts.homeB.path
      )
    }
    const auth = {
      configDir: home,
      envPatch: {},
      provenance: 'profile:a',
      validateResume: () => home
    }
    const cmd = {
      launchAgent: 'claude' as const,
      cols: 80,
      rows: 24,
      command:
        'claude --model "claude-opus-5-6[1m]" "C:\\Program Files (x86)\\José, R&D" "a^b" "a!b!" "say ""q"" & echo unexpected"'
    }
    pinClaudeResume(cmd, auth, 'cmd')
    expect(cmd.command).toContain(
      'claude "--model" "claude-opus-5-6[1m]" "C:\\Program Files (x86)\\José, R&D" "a^b" "a!b!" "say ""q"" & echo unexpected"'
    )
    for (const arg of ['say "q" & a | b > c', 'line\nbreak', '%PATH%', 'a\\"b']) {
      expect(() =>
        pinClaudeResume(
          { launchAgent: 'claude', cols: 80, rows: 24, command: `claude "${arg}"` },
          auth,
          'cmd'
        )
      ).toThrow('could not verify')
    }
    stubPlatform('linux')
    for (const shellOverride of ['tcsh', 'csh', 'unknown']) {
      expect(() =>
        pinClaudeResume(
          { launchAgent: 'claude', cols: 80, rows: 24, command: 'claude', shellOverride },
          auth,
          'posix'
        )
      ).toThrow('could not verify')
    }
    stubPlatform('win32')
    const sequenced = { [sequence]: 'claude --resume fork' }
    pinClaudeResume({ cols: 80, rows: 24, launchAgent: 'claude', env: sequenced }, auth, 'cmd')
    expect(sequenced[sequence]).toContain('Remove-Item -LiteralPath')
    stubPlatform(originalPlatform)
    if (originalPlatform === 'linux') {
      const child = await resume()
      const env = { ...child.spawnOptions.env, [sequence]: 'claude --resume fork' }
      const opts = {
        ...child.spawnOptions,
        env,
        shellOverride: '/bin/fish',
        command: 'claude --resume fork'
      }
      pinClaudeResume(opts, auth, 'posix')
      checkProfile(root, { ...opts, command: env[sequence] }, home, accounts.homeB.path)
      const fish = {
        ...child.spawnOptions,
        shellOverride: '/bin/fish',
        command: 'claude --resume fork'
      }
      pinClaudeResume(fish, auth, 'posix')
      expect(fish.command).toContain('set -e ORCA_CLAUDE_RESUME_HOME')
    }
    await checkRows(providerSession, home, router.systemDefaultHome())
    const original = providerSession.transcriptPath
    providerSession.transcriptPath = join(
      router.systemDefaultHome(),
      'projects',
      'test',
      `${id}.jsonl`
    )
    if (originalPlatform === 'linux') {
      checkProfile(root, (await resume()).spawnOptions, '', accounts.homeB.path)
    }
    providerSession.transcriptPath = original
    const cold = async () => {
      const paneKey = 'tab:leaf'
      const deps = makeRuntimePtySpawnTestDeps('/bin/bash')
      deps.runtime = new OrcaRuntimeService(undefined, undefined, {
        getAgentProviderSessionSnapshot: () => [
          {
            state: 'working',
            agentType: 'claude',
            providerSession,
            paneKey,
            connectionId: null,
            receivedAt: 1,
            stateStartedAt: 1,
            prompt: ''
          }
        ]
      })
      const ctx = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, sessionId: 'gone' })
      const launch = await assemble({
        args: ctx.args,
        launchCommand: undefined,
        env: { CLAUDE_CONFIG_DIR: accounts.homeB.path }
      })
      ctx.spawnOptions = launch.spawnOptions
      ctx.applyTeamRules = launch.applyTeamRules
      const choose = await prepareSavedPtyResume(ctx, {
        sessionId: 'gone',
        paneKey,
        savedResumePaneKey: paneKey
      })
      await choose()
      ctx.applyTeamRules(ctx.spawnOptions)
      return ctx.spawnOptions.env?.CLAUDE_CONFIG_DIR
    }
    await expect(cold()).rejects.toThrow('Reopen it from History')
    await expect(resume('cmd', 'win32', undefined, true)).rejects.toThrow('Reopen it from History')
    expect((await resume('cmd', 'win32')).spawnOptions.command).toContain('ORCA_CLAUDE_RESUME_HOME')
    const second = accounts.savedAccount('b')!
    second.signedOutAt = 2
    providerSession.transcriptPath = original.replace(home, accounts.homeB.path)
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    providerSession.transcriptPath = original
    delete second.signedOutAt
    const previous = second.managedAuthPath
    second.managedAuthPath = home
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    second.managedAuthPath = previous
    const prepare = router.prepareAccount.bind(router)
    const midPick = vi.spyOn(router, 'prepareAccount').mockImplementationOnce(async (...args) => {
      accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'a',
        wsl: {},
        hostPick: { id: 'a', by: 'person', keep: true }
      }
      return prepare(...args)
    })
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(home)
    midPick.mockRestore()
    pick('person', true)
    const start = await resume()
    pick('automatic')
    start.applyTeamRules(start.spawnOptions)
    expect(start.spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    pick('person')
    expect((await resume()).spawnOptions.env?.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    pick('person', true)
    const saved = accounts.savedAccount('a')!
    saved.signedOutAt = 1
    await expect(resume()).rejects.toMatchObject({ reason: 'signed_out' })
    delete saved.signedOutAt
    writeFileSync(claudeStateFile(home), 'invalid')
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture')
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    vi.stubEnv('ANTHROPIC_API_KEY', undefined)
    await expect(resume()).rejects.toMatchObject({ reason: 'cannot_check' })
    writeFileSync(
      join(home, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'test' } })
    )
    expect((await resume()).spawnOptions.env?.ORCA_CLAUDE_RESUME_HOME).toBeUndefined()
    rmSync(join(home, 'settings.json'))
    accounts.removeAccount('a')
    await expect(cold()).rejects.toMatchObject({ reason: 'removed' })
    await expect(resume()).rejects.toMatchObject({ reason: 'removed' })
    await checkNamedPane(accounts, providerSession, pick, stubPlatform, (pane) =>
      resume(undefined, undefined, undefined, false, pane)
    )
    await expect(resume()).rejects.toMatchObject({ reason: 'removed' })
  } finally {
    accounts.uninstall()
    rmSync(root, { force: true, recursive: true })
  }
})
