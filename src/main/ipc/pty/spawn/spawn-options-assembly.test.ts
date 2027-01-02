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
import { unwrapCodexStartupImageCommand } from '#shared/agent-launch/startup/codex-startup-image-command'
import { applyRemoteViewerClipboardEnv } from '../../../pty/host-env/remote-viewer-clipboard-env'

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

describe('remote-viewer SSH marker for full-path Codex launches', () => {
  it('scopes SSH_CONNECTION and clears it for children on POSIX and PowerShell full-path launches', async () => {
    const posixEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(posixEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      shellPath: '/bin/zsh',
      inheritedEnv: {}
    })
    expect(posixEnv).toMatchObject({ ORCA_REMOTE_VIEWER_CLIPBOARD: '1' })
    expect(posixEnv).not.toHaveProperty('SSH_CONNECTION')

    stubPlatform('darwin')
    const posixFull = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '/nonexistent/bin/codex --no-daemon --model o3',
      env: posixEnv,
      getSettings: () => hooksOff
    })
    expect(posixFull.spawnOptions.command).toContain('ORCA_REMOTE_VIEWER_CLIPBOARD')
    expect(posixFull.spawnOptions.command).toContain('127.0.0.1 0 127.0.0.1 0')
    expect(posixFull.spawnOptions.command).toContain('shell_environment_policy.set.SSH_CONNECTION=')
    expect(unwrapCodexStartupImageCommand(posixFull.spawnOptions.command!)).toBe(
      '/nonexistent/bin/codex --no-daemon --model o3'
    )

    // Still scopes SSH_CONNECTION when inline terminal images are disabled.
    const posixNoImages = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '/nonexistent/bin/codex',
      env: posixEnv,
      getSettings: () => ({ ...hooksOff, terminalInlineImages: false })
    })
    expect(posixNoImages.spawnOptions.command).toContain('ORCA_REMOTE_VIEWER_CLIPBOARD')
    expect(posixNoImages.spawnOptions.command).not.toContain('KITTY_WINDOW_ID')

    // Bare codex stays untouched so the interactive shell function handles scoping.
    const barePosix = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: 'codex --model o3',
      env: posixEnv,
      getSettings: () => hooksOff
    })
    expect(barePosix.spawnOptions.command).toBe('codex --model o3')

    // Respects explicit opt-out and env deletions.
    const optedOut = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '/nonexistent/bin/codex',
      env: { ORCA_REMOTE_VIEWER_CLIPBOARD: '0' },
      getSettings: () => ({ ...hooksOff, terminalInlineImages: false })
    })
    expect(optedOut.spawnOptions.command).toBe('/nonexistent/bin/codex')

    const sshDeleted = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '/nonexistent/bin/codex',
      env: posixEnv,
      envToDelete: ['SSH_CONNECTION'],
      getSettings: () => ({ ...hooksOff, terminalInlineImages: false })
    })
    expect(sshDeleted.spawnOptions.command).toBe('/nonexistent/bin/codex')

    // Windows PowerShell full-path codex.exe.
    stubPlatform('win32')
    const pwshEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(pwshEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      inheritedEnv: {}
    })
    expect(pwshEnv).not.toHaveProperty('SSH_CONNECTION')

    const pwshFull = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '& "C:\\Users\\me\\codex.exe" --model o3',
      env: pwshEnv,
      shellOverride: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      getSettings: () => hooksOff
    })
    expect(pwshFull.spawnOptions.command).toContain('$orcaSsh')
    expect(pwshFull.spawnOptions.command).toContain('127.0.0.1 0 127.0.0.1 0')
    expect(pwshFull.spawnOptions.command).toContain(
      "shell_environment_policy.set.SSH_CONNECTION=''"
    )
    expect(pwshFull.spawnOptions.command).toContain('Remove-Item Env:SSH_CONNECTION')
    expect(unwrapCodexStartupImageCommand(pwshFull.spawnOptions.command!)).toBe(
      '& "C:\\Users\\me\\codex.exe" --model o3'
    )

    // Shared-server subcommand skips -c while keeping SSH_CONNECTION scoped.
    const pwshShared = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex' },
      launchCommand: '& "C:\\Users\\me\\codex.exe" agents',
      env: pwshEnv,
      shellOverride: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      getSettings: () => hooksOff
    })
    expect(pwshShared.spawnOptions.command).toContain('$orcaSsh')
    expect(pwshShared.spawnOptions.command).not.toContain('shell_environment_policy')
    expect(unwrapCodexStartupImageCommand(pwshShared.spawnOptions.command!)).toBe(
      '& "C:\\Users\\me\\codex.exe" agents'
    )

    // Existing SSH_CONNECTION / SSH_TTY / hostAllowsOsc52Clipboard=false are respected.
    for (const opts of [
      { inheritedEnv: { SSH_CONNECTION: '10.0.0.1 50000 10.0.0.2 22' } },
      { inheritedEnv: { SSH_TTY: '/dev/pts/0' } },
      { hostAllowsOsc52Clipboard: false }
    ]) {
      const env: Record<string, string> = {}
      applyRemoteViewerClipboardEnv(env, {
        launchAgent: 'codex',
        viewerIsRemote: false,
        hasPairedRemoteClients: true,
        shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        ...opts
      })
      expect(env).not.toHaveProperty('SSH_CONNECTION')
      if (opts.hostAllowsOsc52Clipboard === false) {
        expect(env).not.toHaveProperty('ORCA_REMOTE_VIEWER_CLIPBOARD')
      }
    }
  })
})
