import { spawnProcess } from '@orca/process-host'
import { withCliRuntimeOnPath } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import {
  buildWindowsHostInteractiveLoginSpawn,
  type WindowsHostInteractiveLoginSpawn
} from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import { resolveClaudeCommand } from '../../codex-cli/command'
import {
  isSpawnEnoent,
  isWindowsOnlyAgentCommand,
  windowsOnlyCliMessage
} from '../../codex-cli/windows-only-agent-cli'
import { terminateClaudeProcess } from './claude-login-process-termination'
import { CLAUDE_CLI_NOT_FOUND_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import {
  buildHostClaudeSpawnConfig,
  buildWslClaudeSpawnArgs,
  claudeHostLoginEnv,
  pickClaudeLoginAgentEnv,
  resolveClaudeCommandOverrideAsync,
  type ClaudeCommandConfig,
  type ClaudeCommandOptions,
  type ClaudeSpawnConfig,
  type HostClaudeInvocation
} from './claude-command-login-env'

const MAX_COMMAND_OUTPUT_CHARS = 4_000
const CLAUDE_AUTH_DENIED_PATTERN =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

export type { ClaudeCommandConfig, ClaudeCommandOptions }

export function runClaudeCommandProcess(
  args: string[],
  configDir: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
): Promise<string> {
  if (options?.signal?.aborted) {
    return Promise.reject(new Error('Claude sign-in was cancelled.'))
  }
  const override = options?.agentCommandOverride?.trim()
  if (override && !(configDir.linuxPath && configDir.wslDistro)) {
    return resolveClaudeCommandOverrideAsync(override, options?.agentEnv, options?.signal).then(
      (resolved) => {
        if (options?.signal?.aborted) {
          throw new Error('Claude sign-in was cancelled.')
        }
        return spawnClaudeCommandProcess(args, configDir, timeoutMs, options, resolved)
      }
    )
  }
  return spawnClaudeCommandProcess(args, configDir, timeoutMs, options, null)
}

function spawnClaudeCommandProcess(
  args: string[],
  configDir: ClaudeCommandConfig,
  timeoutMs: number,
  options: ClaudeCommandOptions | undefined,
  explicitInvocation: HostClaudeInvocation | null
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (options?.signal?.aborted) {
      rejectPromise(new Error('Claude sign-in was cancelled.'))
      return
    }
    const isWindowsHostInteractiveLogin =
      process.platform === 'win32' &&
      configDir.linuxPath === null &&
      configDir.wslDistro === null &&
      args[0] === 'auth' &&
      args[1] === 'login'
    const configuredPath = readEnvironmentVariable(
      pickClaudeLoginAgentEnv(options?.agentEnv),
      'PATH',
      process.platform
    )
    // WSL launches never need the host binary, so resolve it lazily.
    let cachedHostClaudeInvocation: HostClaudeInvocation | null = explicitInvocation
    const hostClaudeInvocation = (): HostClaudeInvocation => {
      if (cachedHostClaudeInvocation) {
        return cachedHostClaudeInvocation
      }
      const resolved = resolveClaudeCommand(
        configuredPath !== undefined ? { pathEnv: configuredPath } : {}
      )
      const invocation: HostClaudeInvocation = {
        command: resolved,
        prefixArgs: [],
        isExplicitOverride: false
      }
      // A Windows-only result is never kept, so a later WSL install is found by the next resolve.
      if (!isWindowsOnlyAgentCommand(resolved)) {
        cachedHostClaudeInvocation = invocation
      }
      return invocation
    }
    // The visible-console wrapper relays the login PID so termination reaches it.
    const interactiveLogin = isWindowsHostInteractiveLogin
      ? buildWindowsHostInteractiveLoginSpawn(hostClaudeInvocation().command, [
          ...hostClaudeInvocation().prefixArgs,
          ...args
        ])
      : null
    const spawnConfig = resolveClaudeInvocation(
      args,
      configDir,
      interactiveLogin,
      hostClaudeInvocation,
      options
    )
    const child = spawnProcess({
      program: spawnConfig.command,
      args: spawnConfig.args,
      env: spawnConfig.env,
      // Keep stdin open so Claude's auth callback survives until the browser returns.
      stdio: interactiveLogin
        ? interactiveLogin.stdio
        : [options?.keepStdinOpen ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsVerbatimArguments: spawnConfig.windowsVerbatimArguments
    })
    const stdout = child.stdout
    const stderr = child.stderr
    if (!interactiveLogin && (!stdout || !stderr)) {
      if (options?.keepStdinOpen) {
        child.stdin?.destroy()
      }
      child.kill()
      rejectPromise(new Error('Claude command failed to open output streams.'))
      return
    }
    const completesOnExit =
      process.platform === 'win32' &&
      configDir.linuxPath === null &&
      configDir.wslDistro === null &&
      args[0] === 'auth' &&
      args[1] === 'login'
    const completionEvent = completesOnExit ? 'exit' : 'close'
    let settled = false
    let output = ''
    let timeout: ReturnType<typeof setTimeout> | null = null
    let terminationPending = false

    const cleanupListeners = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      stdout?.off('data', appendOutput)
      stdout?.off('data', forwardStdout)
      stderr?.off('data', appendOutput)
      child.off('error', onError)
      child.off(completionEvent, onDone)
      options?.signal?.removeEventListener('abort', onAbort)
      void interactiveLogin?.cleanup()
      if (options?.keepStdinOpen) {
        child.stdin?.destroy()
      }
      if (completesOnExit) {
        stdout?.destroy()
        stderr?.destroy()
      }
    }
    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupListeners()
      callback()
    }
    const killChild = (afterKill: () => void): void => {
      if (terminationPending || settled) {
        return
      }
      terminationPending = true
      terminateClaudeProcess(child, interactiveLogin, afterKill)
    }
    const forwardStdout = (chunk: Buffer): void => options?.onStdout?.(chunk.toString())
    const appendOutput = (chunk: Buffer): void => {
      output = `${output}${chunk.toString()}`
      if (output.length > MAX_COMMAND_OUTPUT_CHARS) {
        output = output.slice(-MAX_COMMAND_OUTPUT_CHARS)
      }
      if (CLAUDE_AUTH_DENIED_PATTERN.test(output)) {
        killChild(() =>
          settle(() => rejectPromise(new Error('Claude sign-in was denied. Please try again.')))
        )
      }
    }
    const onAbort = (): void => {
      killChild(() => settle(() => rejectPromise(new Error('Claude sign-in was cancelled.'))))
    }
    const onError = (error: Error): void => {
      if (!terminationPending) {
        const windowsOnly = isSpawnEnoent(error)
          ? windowsOnlyCliMessage(spawnConfig.command, 'Claude')
          : null
        settle(() => rejectPromise(windowsOnly ? new Error(windowsOnly) : error))
      }
    }
    const onDone = async (exitEventCode: number | null): Promise<void> => {
      if (terminationPending) {
        return
      }
      const code = (await interactiveLogin?.readExitCode()) ?? exitEventCode
      settle(() => {
        if (code === 0) {
          resolvePromise(output)
          return
        }
        const trimmedOutput = output.trim()
        const isBareStockInteractive =
          Boolean(interactiveLogin) &&
          !hostClaudeInvocation().isExplicitOverride &&
          hostClaudeInvocation().command === 'claude'
        // A bare name means no install was found; the console that said so has already closed.
        rejectPromise(
          new Error(
            trimmedOutput
              ? `Claude command failed: ${trimmedOutput}`
              : isBareStockInteractive
                ? CLAUDE_CLI_NOT_FOUND_MESSAGE
                : `Claude command exited with code ${code ?? 'unknown'}.`
          )
        )
      })
    }

    timeout = setTimeout(() => {
      killChild(() =>
        settle(() => rejectPromise(new Error('Claude sign-in took too long to finish.')))
      )
    }, timeoutMs)
    stdout?.on('data', appendOutput)
    stderr?.on('data', appendOutput)
    if (options?.onStdout) {
      stdout?.on('data', forwardStdout)
    }
    child.on('error', onError)
    child.on(completionEvent, onDone)
    const stdin = options?.keepStdinOpen && !interactiveLogin ? child.stdin : null
    if (stdin && options?.onStdin) {
      // Unhandled EPIPE during exit would crash the host.
      stdin.on('error', (error) =>
        console.warn('[claude-accounts] Claude login stdin:', error.message)
      )
      options.onStdin((text) => {
        if (!settled && !stdin.destroyed) {
          stdin.write(text)
        }
      })
    }
    if (options?.signal?.aborted) {
      onAbort()
    } else {
      options?.signal?.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function resolveClaudeInvocation(
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeInvocation: () => HostClaudeInvocation,
  options: ClaudeCommandOptions | undefined
): ClaudeSpawnConfig {
  const inheritedEnv = { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv)
  if (!interactiveLogin && configDir.linuxPath && configDir.wslDistro) {
    return {
      // The distro's login shell finds Claude installed through nvm or mise.
      command: resolveWslExecutablePath(),
      args: buildWslClaudeSpawnArgs(
        configDir.wslDistro,
        configDir.linuxPath,
        args,
        options?.browser,
        {
          agentCommandOverride: options?.agentCommandOverride,
          agentEnv: options?.agentEnv
        }
      ),
      env: inheritedEnv,
      windowsVerbatimArguments: false
    }
  }
  const invocation = hostClaudeInvocation()
  const env = withCliRuntimeOnPath(
    invocation.command,
    claudeHostLoginEnv(
      inheritedEnv,
      configDir.windowsPath,
      options?.browser,
      options?.networkProxySettings,
      options?.agentEnv
    )
  )
  return buildHostClaudeSpawnConfig(invocation, args, env, interactiveLogin)
}
