import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as pty from 'node-pty'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  CODEX_SHELL_FUNCTION_HELPER_NAME
} from '#shared/shell/launch/agents/codex-shell-function'
import { createFallbackShellPreparation } from './local-pty-fallback-shell'
import { createLocalPtyLaunchPlan, DeferredLocalPtyLaunchPlan } from './local-pty-launch-plan'
import { activateLocalPtySession } from './local-pty-session-activation'

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

afterEach(() => {
  vi.useRealTimers()
  stubPlatform(originalPlatform)
  vi.restoreAllMocks()
})

describe('local PTY Codex shell fallbacks', () => {
  it('restores the full-path binary and clears ORCA_CODEX_BINARY when Unix fallback selects /bin/sh', async () => {
    vi.useFakeTimers()
    stubPlatform('darwin')
    const binary = '/opt/my codex/codex'
    const env: Record<string, string> = {
      SHELL: '/nonexistent/zsh',
      [CODEX_SHELL_FUNCTION_BINARY_ENV]: binary,
      [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --seq`
    }
    const prepare = createFallbackShellPreparation({
      env,
      getShellReadyConfig: () => ({ args: null, env: {} })
    })
    prepare('/bin/sh')
    expect(env[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
    expect(env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).toBe(`'${binary}' --seq`)

    const writes: string[] = []
    let exitCb: ((event: { exitCode: number; signal?: number }) => void) | undefined
    const proc: pty.IPty = {
      pid: 4321,
      cols: 80,
      rows: 24,
      process: 'sh',
      handleFlowControl: false,
      onData: () => ({ dispose() {} }),
      onExit: (cb) => {
        exitCb = cb
        return { dispose() {} }
      },
      write: (data) => {
        writes.push(typeof data === 'string' ? data : data.toString('utf8'))
      },
      resize() {},
      kill() {},
      pause() {},
      resume() {},
      clear() {}
    }

    activateLocalPtySession({
      id: 'local-sh-fallback-1',
      incarnationId: 'inc-1',
      spawn: {
        cols: 80,
        rows: 24,
        cwd: '/tmp',
        command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
        launchAgent: 'codex',
        env: { [CODEX_SHELL_FUNCTION_BINARY_ENV]: binary }
      },
      getOptions: () => ({}),
      plan: {
        startupAgentRecognition: { agent: 'codex', processName: 'codex' },
        defaultCwd: '/tmp',
        cwd: '/tmp',
        wslInfo: null,
        worktreeWslContext: undefined,
        preferredWslContext: undefined,
        launchWslContext: undefined,
        shellPath: '/bin/sh',
        shellArgs: ['-l'],
        effectiveCwd: '/tmp',
        validationCwd: '/tmp',
        startupCommandDeliveredInShellArgs: false,
        windowsFallbackAttempts: [],
        shellReadyLaunch: { args: null, env: {}, supportsReadyMarker: false },
        getFallbackShellReadyConfig: undefined,
        primaryPreLaunchEnv: {},
        isWslShell: false,
        launchWslDistro: null
      },
      env: { SHELL: '/bin/sh' },
      proc,
      reportsChildExitStatus: true,
      spawnedWslDistro: undefined
    })

    // Unwrapped /bin/sh flushes after the post-ready fallback timer; advance timers then clean up.
    await vi.advanceTimersByTimeAsync(250)
    exitCb?.({ exitCode: 0 })

    expect(writes.join('')).toContain(`'${binary}' --profile work`)
    expect(writes.join('')).not.toContain(CODEX_SHELL_FUNCTION_HELPER_NAME)
  })

  it('passes ORCA_CODEX_BINARY from createLocalPtyLaunchPlan into Windows PowerShell cmd.exe fallback', () => {
    stubPlatform('win32')
    const result = createLocalPtyLaunchPlan(
      {
        cols: 80,
        rows: 24,
        cwd: 'C:\\repo',
        shellOverride: 'powershell.exe',
        command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work 'fix it'`,
        launchAgent: 'codex',
        env: {
          [CODEX_SHELL_FUNCTION_BINARY_ENV]: 'C:\\Program Files\\Codex\\codex.exe'
        }
      },
      () => ({
        getWindowsPowerShellImplementation: () => 'powershell.exe'
      })
    )
    const plan = result instanceof DeferredLocalPtyLaunchPlan ? result.finish(null) : result
    const cmdAttempt = plan.windowsFallbackAttempts.find((attempt) =>
      attempt.shellPath.toLowerCase().endsWith('cmd.exe')
    )
    expect(cmdAttempt).toBeDefined()
    expect(cmdAttempt?.startupCommand).toBe(
      '"C:\\Program Files\\Codex\\codex.exe" --profile work "fix it"'
    )
  })
})
