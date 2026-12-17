import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { resolveLocalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-pty-options'
import { agentLaunchQuotingShell } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { resolvePtySpawnStartupTarget } from '../host-env/spawn-startup-target'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'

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

it('refuses to start an automation when its validated directory disappears', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-automation-cwd-'))
  const startDir = process.platform === 'win32' ? 'nested' : 'nested '
  const cwd = join(path, startDir)
  try {
    await mkdir(cwd)
    const start = () =>
      resolvePtySpawnStartupTarget({
        worktreeId: 'workspace',
        cwd,
        automationStartDir: startDir,
        sessionId: undefined,
        shellOverride: undefined,
        plannedPty: { shellOverride: undefined, terminalWindowsWslDistro: null },
        projectRuntimeSource: {
          kind: 'store',
          store: undefined,
          workspace: {
            id: 'workspace',
            path,
            connectionId: null,
            repo: null,
            folderWorkspace: null
          }
        },
        preAdopted: false,
        getSettings: undefined,
        resolveStartupCwd: () => path
      })
    expect(resolve((await start()).cwd ?? '')).toBe(cwd)
    await rm(cwd, { recursive: true })

    await expect(start()).rejects.toThrow('Could not open automation start folder')
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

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
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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
