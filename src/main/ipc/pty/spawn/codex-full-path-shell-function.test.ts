import { afterEach, describe, expect, it, vi } from 'vitest'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { CODEX_SHELL_FUNCTION_BINARY_ENV } from '#shared/shell/launch/agents/codex-shell-function'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'codex' },
    env: {},
    envToDelete: [],
    launchCommand: "'/opt/my codex/codex' --profile work",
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

afterEach(() => {
  stubPlatform(originalPlatform)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('full-path Codex routing through the codex shell function', () => {
  it('routes POSIX full-path launches on bash/zsh/fish through codex without image wrapper text', async () => {
    stubPlatform('darwin')
    for (const shellOverride of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish']) {
      const { spawnOptions, env, launchCommand } = await assemble({
        shellOverride,
        envToDelete: [CODEX_SHELL_FUNCTION_BINARY_ENV]
      })
      expect(spawnOptions.command).toBe('codex --profile work')
      expect(env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/opt/my codex/codex')
      expect(spawnOptions.envToDelete).not.toContain(CODEX_SHELL_FUNCTION_BINARY_ENV)
      // Recorded launchCommand stays the user-facing command for session metadata.
      expect(launchCommand).toBe("'/opt/my codex/codex' --profile work")
    }
  })

  it('routes PowerShell full-path launches through codex and leaves cmd.exe untouched', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)

    const ps = await assemble({
      launchCommand: '& "C:\\Program Files\\Codex\\codex.exe" --profile work',
      shellOverride: 'powershell.exe'
    })
    expect(ps.spawnOptions.command).toBe('codex --profile work')
    expect(ps.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('C:\\Program Files\\Codex\\codex.exe')

    const cmd = await assemble({
      launchCommand: '"C:\\Program Files\\Codex\\codex.exe" --profile work',
      shellOverride: 'cmd.exe'
    })
    expect(cmd.spawnOptions.command).toBe('"C:\\Program Files\\Codex\\codex.exe" --profile work')
    expect(cmd.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })

  it('routes WSL full-path launches and setup-sequenced launches through codex', async () => {
    stubPlatform('win32')
    const wsl = await assemble({
      launchCommand: "'/home/me/.local/bin/codex' --profile work",
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu'
    })
    expect(wsl.spawnOptions.command).toBe('codex --profile work')
    expect(wsl.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/home/me/.local/bin/codex')

    stubPlatform('darwin')
    const sequenced = await assemble({
      shellOverride: '/bin/zsh',
      launchCommand: `bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
      env: {
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: "'/opt/homebrew/bin/codex' --profile work"
      }
    })
    expect(sequenced.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBe('codex --profile work')
    expect(sequenced.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/opt/homebrew/bin/codex')
  })

  it('skips routing for unwrapped shells and remote SSH connections', async () => {
    stubPlatform('darwin')
    const unwrapped = await assemble({ shellOverride: '/usr/local/bin/nu' })
    expect(unwrapped.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
    expect(unwrapped.spawnOptions.command).not.toBe('codex --profile work')

    const ssh = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex', connectionId: 'ssh-1' },
      shellOverride: '/bin/zsh'
    })
    expect(ssh.spawnOptions.command).toBe("'/opt/my codex/codex' --profile work")
    expect(ssh.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })
})
