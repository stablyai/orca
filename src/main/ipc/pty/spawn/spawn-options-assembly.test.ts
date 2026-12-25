import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import * as hostReadableTranscriptPath from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
import * as wslDistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import { resolveLocalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-pty-options'
import { agentLaunchQuotingShell } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { resolvePtySpawnStartupTarget } from '../host-env/spawn-startup-target'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'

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
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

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

  it('covers a launch that waits for the setup script', async () => {
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      launchCommand: 'bash -c gate',
      env: { ORCA_SEQUENCED_STARTUP_COMMAND: "claude --dangerously-skip-permissions 'fix it'" }
    })
    expect(spawnOptions.env?.ORCA_SEQUENCED_STARTUP_COMMAND).toBe("claude 'fix it'")
  })

  it('applies a rule that arrives after the launch was put together', async () => {
    const { spawnOptions, applyTeamRules } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'GOOSE_MODE=auto goose',
      env: { KEEP: '1' }
    })
    // Project variables arrive as a new environment object.
    spawnOptions.env = { ...spawnOptions.env, GOOSE_MODE: 'auto' }
    setAgentFullAccessPolicy(() => true)
    applyTeamRules(spawnOptions)
    expect(spawnOptions.command).toBe('goose')
    expect(spawnOptions.env).toMatchObject({ KEEP: '1' })
    expect(spawnOptions.env).not.toHaveProperty('GOOSE_MODE')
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

  it('reads the command the way the terminal shell will', async () => {
    stubPlatform('win32')
    setAgentFullAccessPolicy(() => true)
    const cmd = await assemble({
      launchCommand: 'claude --dangerously^-skip-permissions',
      shellOverride: 'cmd.exe'
    })
    expect(cmd.spawnOptions.command).toBe('claude')
  })
})

// Claude exits as root on its bypass switch; the host that spawns the shell owns that uid.
describe.skipIf(process.platform === 'win32')('root-host Claude spawn', () => {
  it('spawns without the switch and with a pane notice only when this host runs as root', async () => {
    vi.spyOn(process, 'getuid').mockReturnValue(0)
    const root = await assemble()
    expect(root.spawnOptions.command).toBe('claude')
    expect(root.spawnOptions.startupNotice).toContain('[orca]')
    vi.spyOn(process, 'getuid').mockReturnValue(1000)
    const user = await assemble()
    expect(user.spawnOptions.command).toBe('claude --dangerously-skip-permissions')
    expect(user.spawnOptions.startupNotice).toBeUndefined()
  })
})

describe('Windows missing Git Bash fallback during spawn preparation', () => {
  it('resolves git-bash to powershell.exe when unavailable and preserves git-bash when installed', async () => {
    const winEnv = { ProgramFiles: 'C:\\Program Files' }
    const missing = await gitBash.resolveEffectiveWindowsTerminalShellAsync('git-bash', {
      platform: 'win32',
      env: winEnv,
      pathExists: async () => false
    })
    const installed = await gitBash.resolveEffectiveWindowsTerminalShellAsync('git-bash', {
      platform: 'win32',
      env: winEnv,
      pathExists: async (candidate) => candidate === 'C:\\Program Files\\Git\\bin\\bash.exe'
    })
    expect(missing).toBe('powershell.exe')
    expect(installed).toBe('git-bash')
  })

  it('falls back to PowerShell quoting and shellOverride when saved git-bash is unavailable', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    vi.spyOn(gitBash, 'resolveEffectiveWindowsTerminalShellAsync').mockResolvedValue(
      'powershell.exe'
    )

    const pty = resolveLocalPtyOptions({ terminalWindowsShell: 'git-bash' }, undefined, undefined)
    expect(pty.shellOverride).toBe('powershell.exe')
    expect(agentLaunchQuotingShell({ platform: 'win32', pty })).toBe('powershell')

    const result = await assemble({
      launchCommand: 'claude',
      env: { ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: "C:\\Users\\dev\\bob's plugin" },
      shellOverride: 'git-bash',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: assemblePtySpawnLaunchOptions only reads terminalWindowsShell in this test.
      getSettings: () => ({ terminalWindowsShell: 'git-bash' }) as never
    })

    expect(result.spawnOptions.shellOverride).toBe('powershell.exe')
    expect(result.spawnOptions.command).toBe("claude --plugin-dir 'C:\\Users\\dev\\bob''s plugin'")
  })

  it('keeps POSIX quoting and git-bash shellOverride when Git Bash is installed', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(true)
    vi.spyOn(gitBash, 'resolveEffectiveWindowsTerminalShellAsync').mockResolvedValue('git-bash')

    const pty = resolveLocalPtyOptions({ terminalWindowsShell: 'git-bash' }, undefined, undefined)
    expect(pty.shellOverride).toBe('git-bash')
    expect(agentLaunchQuotingShell({ platform: 'win32', pty })).toBe('posix')

    const result = await assemble({
      launchCommand: 'claude',
      env: { ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: "C:\\Users\\dev\\bob's plugin" },
      shellOverride: 'git-bash',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: assemblePtySpawnLaunchOptions only reads terminalWindowsShell in this test.
      getSettings: () => ({ terminalWindowsShell: 'git-bash' }) as never
    })

    expect(result.spawnOptions.shellOverride).toBe('git-bash')
    expect(result.spawnOptions.command).toBe(
      `claude --plugin-dir 'C:'"\\\\"'Users'"\\\\"'dev'"\\\\"'bob'"'"'s plugin'`
    )
  })

  it('defers Git Bash checks in startup target resolution until after WSL and SSH routing', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    const baseArgs = {
      worktreeId: undefined,
      sessionId: undefined,
      shellOverride: undefined,
      preAdopted: true,
      getSettings: () => ({ terminalWindowsShell: 'git-bash' }),
      resolveStartupCwd: (_id: string | undefined, cwd: string | undefined) => cwd
    }

    const wslRuntime = await resolvePtySpawnStartupTarget({
      ...baseArgs,
      cwd: 'C:\\repo',
      preAdopted: false,
      projectRuntimeSource: {
        kind: 'sent',
        projectRuntime: {
          status: 'resolved',
          runtime: {
            kind: 'wsl',
            hostPlatform: 'wsl',
            projectId: 'proj-1',
            distro: 'Ubuntu',
            reason: 'project-override',
            cacheKey: 'proj-1:wsl:Ubuntu'
          }
        }
      }
    })
    expect(wslRuntime.terminalRuntimeOptions.shellOverride).toBe('wsl.exe')
    expect(wslRuntime.expectedWslDistro).toBe('Ubuntu')
    expect(wslRuntime.gitBashAvailable).toBeUndefined()

    const wslUncCwd = await resolvePtySpawnStartupTarget({
      ...baseArgs,
      cwd: '\\\\wsl$\\Ubuntu\\home\\dev\\repo',
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined }
    })
    expect(wslUncCwd.expectedWslDistro).toBe('Ubuntu')
    expect(wslUncCwd.codexSelectionTarget).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(wslUncCwd.gitBashAvailable).toBeUndefined()

    const sshRemote = await resolvePtySpawnStartupTarget({
      ...baseArgs,
      cwd: '/home/dev/repo',
      connectionId: 'ssh-host',
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined }
    })
    expect(sshRemote.gitBashAvailable).toBeUndefined()

    const localHost = await resolvePtySpawnStartupTarget({
      ...baseArgs,
      cwd: 'C:\\repo',
      projectRuntimeSource: { kind: 'sent', projectRuntime: undefined }
    })
    expect(localHost.terminalRuntimeOptions.shellOverride).toBe('powershell.exe')
    expect(localHost.gitBashAvailable).toBe(false)

    // Session-implied WSL routes also skip Git Bash fallback during options assembly.
    const wslSessionAssembly = await assemble({
      launchCommand: undefined,
      codexRuntime: 'host',
      expectedWslDistro: 'Ubuntu',
      shellOverride: 'git-bash',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: assemblePtySpawnLaunchOptions only reads terminalWindowsShell in this test.
      getSettings: () => ({ terminalWindowsShell: 'git-bash' }) as never
    })
    expect(wslSessionAssembly.spawnOptions.shellOverride).toBe('git-bash')
  })
})

describe('Claude agent-view plugin launch arg ordering', () => {
  it('places --plugin-dir after permission and resume flags during Claude spawn assembly (#69344)', async () => {
    stubPlatform('darwin')
    if (process.getuid) {
      vi.spyOn(process, 'getuid').mockReturnValue(1000)
    }
    const pluginDir =
      '/Users/dev/Library/Application Support/orca/claude-agent-view/843c8369f39e6a9d4c63/orca-agent-view'
    const result = await assemble({
      launchCommand:
        "claude '--dangerously-skip-permissions' '--resume' 'session-1' '--fork-session'",
      env: { ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: pluginDir }
    })

    expect(result.spawnOptions.command).toBe(
      `claude '--dangerously-skip-permissions' '--resume' 'session-1' '--fork-session' --plugin-dir '${pluginDir}'`
    )
  })
})

describe('Claude fork resume without a transcript (#72389)', () => {
  const forkLaunch = {
    cols: 80,
    rows: 24,
    launchAgent: 'claude',
    launchConfig: { agentArgs: '', agentEnv: {}, forkParentSessionId: 'parent-1' },
    resumeProviderSession: { key: 'session_id', id: 'fork-1' } as const
  }
  let claudeHome: string

  beforeEach(() => {
    stubPlatform('darwin')
    if (process.getuid) {
      vi.spyOn(process, 'getuid').mockReturnValue(1000)
    }
    claudeHome = mkdtempSync(join(tmpdir(), 'orca-claude-fork-'))
    vi.stubEnv('HOME', claudeHome)
    vi.stubEnv('USERPROFILE', claudeHome)
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome)
  })

  afterEach(() => {
    rmSync(claudeHome, { recursive: true, force: true })
  })

  it("reopens the parent's copy when the fork wrote no transcript", async () => {
    const result = await assemble({
      launchCommand: "claude '--resume' 'fork-1'",
      args: forkLaunch
    })

    expect(result.spawnOptions.command).toBe("claude '--resume' 'parent-1' '--fork-session'")
  })

  it("reopens the parent's copy when a WSL distro's share has no fork transcript", async () => {
    const guestTranscript = '/home/u/.claude/projects/-repo/fork-1.jsonl'
    vi.spyOn(wslDistroGate, 'isWslDistroRunning').mockResolvedValue(true)
    const probe = vi
      .spyOn(hostReadableTranscriptPath, 'toHostReadableTranscriptPath')
      .mockResolvedValue(null)

    const result = await assemble({
      launchCommand: "claude '--resume' 'fork-1'",
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu',
      args: {
        ...forkLaunch,
        resumeProviderSession: { key: 'session_id', id: 'fork-1', transcriptPath: guestTranscript }
      }
    })

    expect(probe).toHaveBeenCalledWith(
      guestTranscript,
      expect.objectContaining({ wslDistro: 'Ubuntu' })
    )
    expect(result.spawnOptions.command).toBe("claude '--resume' 'parent-1' '--fork-session'")
  })
})

describe('Claude resume without a transcript (#81800)', () => {
  const emptyLaunch = {
    cols: 80,
    rows: 24,
    launchAgent: 'claude',
    launchConfig: { agentArgs: '', agentEnv: {} },
    resumeProviderSession: { key: 'session_id', id: 'empty-1' } as const
  }
  let claudeHome: string

  beforeEach(() => {
    stubPlatform('darwin')
    if (process.getuid) {
      vi.spyOn(process, 'getuid').mockReturnValue(1000)
    }
    claudeHome = mkdtempSync(join(tmpdir(), 'orca-claude-empty-'))
    vi.stubEnv('HOME', claudeHome)
    vi.stubEnv('USERPROFILE', claudeHome)
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome)
  })

  afterEach(() => {
    rmSync(claudeHome, { recursive: true, force: true })
  })

  it('starts a fresh session when a never-prompted pane wrote no transcript', async () => {
    const result = await assemble({
      launchCommand: "claude '--dangerously-skip-permissions' '--resume' 'empty-1'",
      args: emptyLaunch
    })

    expect(result.spawnOptions.command).toBe("claude '--dangerously-skip-permissions'")
    expect(result.resumeArgvDropped).toBe(true)
  })

  it('strips a sequenced never-prompted resume from the startup env', async () => {
    const result = await assemble({
      launchCommand: "claude '--resume' 'empty-1'",
      env: { ORCA_SEQUENCED_STARTUP_COMMAND: "claude '--resume' 'empty-1'" },
      args: emptyLaunch
    })

    expect(result.spawnOptions.command).toBe('claude')
    expect(result.env?.ORCA_SEQUENCED_STARTUP_COMMAND).toBe('claude')
    expect(result.resumeArgvDropped).toBe(true)
  })

  it('strips a never-prompted sequenced resume hidden behind the setup wrapper', async () => {
    const result = await assemble({
      launchCommand: `bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
      env: { ORCA_SEQUENCED_STARTUP_COMMAND: "claude '--resume' 'empty-1'" },
      args: emptyLaunch
    })

    expect(result.spawnOptions.command).toBe(`bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`)
    expect(result.env?.ORCA_SEQUENCED_STARTUP_COMMAND).toBe('claude')
    expect(result.resumeArgvDropped).toBe(true)
  })

  it('keeps a sequenced wrapper resume when the session transcript is present', async () => {
    const transcript = join(claudeHome, 'projects', '-tmp-repo', 'empty-1.jsonl')
    mkdirSync(join(claudeHome, 'projects', '-tmp-repo'), { recursive: true })
    writeFileSync(transcript, '{}\n')

    const result = await assemble({
      launchCommand: `bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
      env: { ORCA_SEQUENCED_STARTUP_COMMAND: "claude '--resume' 'empty-1'" },
      args: {
        ...emptyLaunch,
        resumeProviderSession: { key: 'session_id', id: 'empty-1', transcriptPath: transcript }
      }
    })

    expect(result.env?.ORCA_SEQUENCED_STARTUP_COMMAND).toBe("claude '--resume' 'empty-1'")
    expect(result.resumeArgvDropped).toBe(false)
  })

  it('drops --resume when the command effort differs from the recorded session effort', async () => {
    const result = await assemble({
      launchCommand: "claude '--effort' 'low' '--resume' 'empty-1'",
      args: {
        ...emptyLaunch,
        resumeProviderSession: { key: 'session_id', id: 'empty-1', effort: 'high' }
      }
    })

    expect(result.spawnOptions.command).toBe("claude '--effort' 'low'")
    expect(result.resumeArgvDropped).toBe(true)
  })

  it('keeps --resume when the session transcript is present', async () => {
    const transcript = join(claudeHome, 'projects', '-tmp-repo', 'empty-1.jsonl')
    mkdirSync(join(claudeHome, 'projects', '-tmp-repo'), { recursive: true })
    writeFileSync(transcript, '{}\n')

    const result = await assemble({
      launchCommand: "claude '--resume' 'empty-1'",
      args: {
        ...emptyLaunch,
        resumeProviderSession: { key: 'session_id', id: 'empty-1', transcriptPath: transcript }
      }
    })

    expect(result.spawnOptions.command).toBe("claude '--resume' 'empty-1'")
    expect(result.resumeArgvDropped).toBe(false)
  })

  it('keeps --resume when the transcript cannot be read', async () => {
    const transcript = join(claudeHome, 'projects', '-tmp-repo', 'empty-1.jsonl')
    mkdirSync(join(claudeHome, 'projects', '-tmp-repo'), { recursive: true })
    writeFileSync(transcript, '{}\n')
    chmodSync(transcript, 0)

    const result = await assemble({
      launchCommand: "claude '--resume' 'empty-1'",
      args: {
        ...emptyLaunch,
        resumeProviderSession: { key: 'session_id', id: 'empty-1', transcriptPath: transcript }
      }
    })

    expect(result.spawnOptions.command).toBe("claude '--resume' 'empty-1'")
    expect(result.resumeArgvDropped).toBe(false)
  })
})

describe('Windows native ORIGINAL_PATH cleanup', () => {
  it('deletes inherited ORIGINAL_PATH only on native Windows spawns while keeping explicit pane or project values', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    vi.stubEnv('ORIGINAL_PATH', undefined)

    const native = await assemble({ launchCommand: undefined })
    expect(native.spawnOptions.envToDelete).toContain('ORIGINAL_PATH')

    const deduped = await assemble({
      launchCommand: undefined,
      envToDelete: ['ORIGINAL_PATH']
    })
    expect(deduped.spawnOptions.envToDelete?.filter((key) => key === 'ORIGINAL_PATH')).toEqual([
      'ORIGINAL_PATH'
    ])

    const explicitPane = await assemble({
      launchCommand: undefined,
      env: { ORIGINAL_PATH: 'C:\\custom\\bin' }
    })
    expect(explicitPane.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')
    expect(explicitPane.spawnOptions.env?.ORIGINAL_PATH).toBe('C:\\custom\\bin')

    const explicitProject = await assemble({
      launchCommand: undefined,
      args: { cols: 80, rows: 24, worktreeId: 'repo-1::C:\\repo' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: injectTerminalProjectEnv only reads these store lookup methods.
      store: {
        getRepo: () => undefined,
        getProjects: () => [
          { id: 'proj-1', config: { envVars: { ORIGINAL_PATH: 'C:\\project\\bin' } } }
        ],
        getProjectHostSetups: () => [{ projectId: 'proj-1', repoId: 'repo-1' }]
      } as never
    })
    expect(explicitProject.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')
    expect(explicitProject.spawnOptions.env?.ORIGINAL_PATH).toBe('C:\\project\\bin')

    const wslRuntime = await assemble({
      launchCommand: undefined,
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu'
    })
    expect(wslRuntime.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')

    const wslDistroOnly = await assemble({
      launchCommand: undefined,
      codexRuntime: 'host',
      expectedWslDistro: 'Ubuntu'
    })
    expect(wslDistroOnly.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')

    const localWslWorktree = await assemble({
      args: { cols: 80, rows: 24, worktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\me\\repo' },
      cwd: 'C:\\repo',
      isDaemonHostSpawn: false,
      launchCommand: undefined,
      shellOverride: 'powershell.exe'
    })
    expect(localWslWorktree.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')

    const ssh = await assemble({
      launchCommand: undefined,
      args: { cols: 80, rows: 24, connectionId: 'ssh-host' }
    })
    expect(ssh.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')

    stubPlatform('linux')
    const posix = await assemble({ launchCommand: undefined })
    expect(posix.spawnOptions.envToDelete).not.toContain('ORIGINAL_PATH')
  })
})

describe('Windows project env in WSL shells', () => {
  it('names only project-supplied variables in WSLENV', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)
    vi.stubEnv('WSLENV', 'KEEP/p')

    const result = await assemble({
      launchCommand: undefined,
      shellOverride: 'wsl.exe',
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu',
      env: { SSH_CONNECTION: 'host-session' },
      args: { cols: 80, rows: 24, worktreeId: 'repo-1::C:\\repo' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: injectTerminalProjectEnv only reads these store lookup methods.
      store: {
        getRepo: () => undefined,
        getProjects: () => [
          {
            id: 'proj-1',
            config: {
              envVars: { APP_ENV: 'staging', 'X:HOST_SECRET': 'x', SSH_CONNECTION: 'project' }
            }
          }
        ],
        getProjectHostSetups: () => [{ projectId: 'proj-1', repoId: 'repo-1' }]
      } as never
    })

    expect(result.spawnOptions.env).toMatchObject({
      APP_ENV: 'staging',
      SSH_CONNECTION: 'host-session',
      WSLENV: 'KEEP/p:APP_ENV'
    })
  })
})
