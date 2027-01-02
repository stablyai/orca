import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSequencedSetupAgentCommands,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  CODEX_SHELL_FUNCTION_HELPER_NAME
} from '#shared/shell/launch/agents/codex-shell-function'
import * as gitBash from '../shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from '../../ipc/pty/spawn/spawn-options-assembly'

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

describe('full-path Codex routing through __orca_codex_launch', () => {
  it('routes POSIX full-path launches on bash/zsh/fish through __orca_codex_launch', async () => {
    stubPlatform('darwin')
    for (const shellOverride of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish']) {
      const { spawnOptions, env, launchCommand } = await assemble({
        shellOverride,
        envToDelete: [CODEX_SHELL_FUNCTION_BINARY_ENV]
      })
      expect(spawnOptions.command).toBe(`${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`)
      expect(env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/opt/my codex/codex')
      expect(spawnOptions.envToDelete).not.toContain(CODEX_SHELL_FUNCTION_BINARY_ENV)
      expect(launchCommand).toBe("'/opt/my codex/codex' --profile work")
    }
  })

  it('routes PowerShell full-path launches through __orca_codex_launch and leaves cmd.exe untouched', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)

    const ps = await assemble({
      launchCommand: '& "C:\\Program Files\\Codex\\codex.exe" --profile work',
      shellOverride: 'powershell.exe'
    })
    expect(ps.spawnOptions.command).toBe(`${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`)
    expect(ps.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('C:\\Program Files\\Codex\\codex.exe')

    const cmd = await assemble({
      launchCommand: '"C:\\Program Files\\Codex\\codex.exe" --profile work',
      shellOverride: 'cmd.exe'
    })
    expect(cmd.spawnOptions.command).toBe('"C:\\Program Files\\Codex\\codex.exe" --profile work')
    expect(cmd.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })

  it('routes WSL launches and scopes sequenced POSIX launches inline without polluting parent env', async () => {
    stubPlatform('win32')
    const wsl = await assemble({
      launchCommand: "'/home/me/.local/bin/codex' --profile work",
      codexRuntime: 'wsl',
      expectedWslDistro: 'Ubuntu'
    })
    expect(wsl.spawnOptions.command).toBe(`${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`)
    expect(wsl.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/home/me/.local/bin/codex')

    stubPlatform('darwin')
    const sequenced = await assemble({
      shellOverride: '/bin/zsh',
      launchCommand: `bash -c 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
      env: {
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: "'/opt/homebrew/bin/codex' --profile work"
      }
    })
    expect(sequenced.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBe(
      `${CODEX_SHELL_FUNCTION_BINARY_ENV}='/opt/homebrew/bin/codex' ${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`
    )
    expect(sequenced.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })

  it('avoids double-escaping sequenced Windows PowerShell prompts for .exe and .cmd full paths', async () => {
    stubPlatform('win32')
    gitBash.setGitBashAvailabilityCacheForTests(false)

    for (const [binary, rawCommand] of [
      [
        'C:\\Program Files\\Codex\\codex.exe',
        `& 'C:\\Program Files\\Codex\\codex.exe' '--' 'fix "x"'`
      ],
      [
        'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd',
        `& 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd' '--' 'fix "x"'`
      ]
    ] as const) {
      const sequenced = createSequencedSetupAgentCommands({
        runnerScriptPath: 'C:\\repo\\setup.cmd',
        startupCommand: rawCommand,
        launchAgent: 'codex',
        platform: 'windows'
      })
      const expected = `$env:${CODEX_SHELL_FUNCTION_BINARY_ENV}='${binary}'; ${CODEX_SHELL_FUNCTION_HELPER_NAME} '--' 'fix "x"'`
      expect(sequenced.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBe(expected)

      const assembled = await assemble({
        shellOverride: 'powershell.exe',
        launchCommand: sequenced.startupCommand,
        env: { ...sequenced.startupEnv }
      })
      expect(assembled.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBe(expected)
      expect(assembled.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
    }
  })

  it('skips routing for unwrapped shells and remote SSH connections', async () => {
    stubPlatform('darwin')
    const unwrapped = await assemble({ shellOverride: '/usr/local/bin/nu' })
    expect(unwrapped.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
    expect(unwrapped.spawnOptions.command).not.toBe(
      `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`
    )

    const ssh = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'codex', connectionId: 'ssh-1' },
      shellOverride: '/bin/zsh'
    })
    expect(ssh.spawnOptions.command).toBe("'/opt/my codex/codex' --profile work")
    expect(ssh.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })
})
