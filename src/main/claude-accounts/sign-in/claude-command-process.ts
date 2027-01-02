import { withSignInReason, loginFailureReason } from '../../telemetry/sign-in-failure'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  SHELL_NETWORK_ENVIRONMENT_KEYS,
  withSignInNetwork
} from '../../shell-environment/sign-in-network-environment'
import { spawnProcess } from '@orca/process-host'
import { buildWindowsCmdShimCommandLine } from '@orca/process-host/windows-command-line'
import { withCliRuntimeOnPath } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  buildWindowsHostInteractiveLoginSpawn,
  type WindowsHostInteractiveLoginSpawn
} from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '#shared/shell/wsl/wsl-login-shell-command'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { resolveClaudeCommand } from '../../codex-cli/command'
import {
  isSpawnEnoent,
  isWindowsOnlyAgentCommand,
  windowsOnlyCliMessage
} from '../../codex-cli/windows-only-agent-cli'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import { terminateClaudeProcess } from './claude-login-process-termination'
import { stripInheritedAgentSessionEnv } from '#shared/agent-launch/startup/parent-agent-session-env'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import {
  captureClaudeLoginBaseline,
  claudeLoginEnv,
  formatClaudeCommandExitError,
  resolveClaudeUnknownExitError,
  wslClaudeCommand,
  type ClaudeCommandConfig,
  type ClaudeCommandOptions
} from './claude-login-credentials-check'

export type { ClaudeCommandConfig, ClaudeCommandOptions }

const MAX_COMMAND_OUTPUT_CHARS = 4_000
const CLAUDE_AUTH_DENIED_PATTERN =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

export async function runClaudeCommandProcess(
  args: string[],
  configDir: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
): Promise<string> {
  const isHostLogin =
    configDir.linuxPath === null &&
    configDir.wslDistro === null &&
    args[0] === 'auth' &&
    args[1] === 'login'
  const isWindowsHostInteractiveLogin = isHostLogin && process.platform === 'win32'
  let chatBase =
    isHostLogin && options?.resolveBaseEnvironment
      ? await waitForPromiseWithSignal(options.resolveBaseEnvironment(), options.signal).catch(
          () => null
        )
      : null
  if (options?.signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  const initialLoginBaseline = isWindowsHostInteractiveLogin
    ? await captureClaudeLoginBaseline(configDir.windowsPath)
    : null
  if (options?.signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  let hostClaudeCommand =
    configDir.linuxPath && configDir.wslDistro ? 'claude' : resolveClaudeCommand()
  let networkKeys = SHELL_NETWORK_ENVIRONMENT_KEYS
  if (
    isHostLogin &&
    (hostClaudeCommand === 'claude' || isWindowsOnlyAgentCommand(hostClaudeCommand)) &&
    options?.resolveBaseEnvironment
  ) {
    const { recoverAccountCommand, startFindsAccountCommand } =
      await import('../../providers/accounts/account-cli-command')
    const recovered = await waitForPromiseWithSignal(
      recoverAccountCommand(
        'claude',
        chatBase,
        options.resolveBaseEnvironment,
        options.configuredCommand,
        options.signal
      ),
      options.signal
    ).catch((error: unknown) => {
      if (options.signal?.aborted) {
        throw new Error('Claude sign-in was cancelled.')
      }
      throw error
    })
    if (recovered) {
      hostClaudeCommand = recovered.command
      chatBase = recovered.env
      if (chatBase?.PATH || chatBase?.Path) {
        networkKeys = [...SHELL_NETWORK_ENVIRONMENT_KEYS, 'PATH']
      }
    } else {
      const { signal } = options
      const startable = await waitForPromiseWithSignal(
        startFindsAccountCommand('claude', hostClaudeCommand, signal),
        signal
      ).catch((error: unknown) => {
        if (signal?.aborted) {
          return false
        }
        throw error
      })
      if (options.signal?.aborted) {
        throw new Error('Claude sign-in was cancelled.')
      }
      // Starting it anyway would only flash a console on Windows before failing.
      if (!startable) {
        throw claudeMissingError(hostClaudeCommand)
      }
    }
  }
  return new Promise((resolvePromise, rejectPromise) => {
    // The visible-console wrapper relays the login PID so termination reaches it.
    const interactiveLogin = isWindowsHostInteractiveLogin
      ? buildWindowsHostInteractiveLoginSpawn(hostClaudeCommand, args)
      : null
    const spawnConfig = resolveClaudeInvocation(
      args,
      configDir,
      interactiveLogin,
      hostClaudeCommand,
      options,
      chatBase,
      networkKeys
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
      const error = new Error('Claude command failed to open output streams.')
      rejectPromise(withSignInReason(error, 'cli_unrunnable'))
      return
    }
    const completesOnExit = isWindowsHostInteractiveLogin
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
          settle(() =>
            rejectPromise(
              Object.assign(new HostCopyError('claudeSignInDenied'), { signInOutcome: 'refused' })
            )
          )
        )
      }
    }
    const onAbort = (): void => {
      killChild(() => settle(() => rejectPromise(new Error('Claude sign-in was cancelled.'))))
    }
    const onError = (error: Error): void => {
      if (!terminationPending) {
        let failure = error
        if (isSpawnEnoent(error)) {
          const { command } = spawnConfig
          if (command === 'claude' || isWindowsOnlyAgentCommand(command)) {
            failure = claudeMissingError(command)
          }
        }
        if (failure === error) {
          withSignInReason(error, configDir.wslDistro ? 'wsl_setup' : 'cli_unrunnable')
        }
        settle(() => rejectPromise(failure))
      }
    }
    const onDone = async (exitEventCode: number | null): Promise<void> => {
      if (terminationPending || settled) {
        return
      }
      // The process already exited; stop the login timeout before async exit/credential reads.
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      const relayExitCode = interactiveLogin ? await interactiveLogin.readExitCode() : undefined
      if (terminationPending || settled) {
        return
      }
      const code = typeof relayExitCode === 'string' ? 1 : (relayExitCode ?? exitEventCode)
      if (code === 0 && interactiveLogin !== null && relayExitCode === null) {
        const failure = await resolveClaudeUnknownExitError(
          configDir.windowsPath,
          initialLoginBaseline
        )
        if (terminationPending || settled) {
          return
        }
        if (failure) {
          settle(() => rejectPromise(failure))
          return
        }
      }
      settle(() => {
        if (code === 0) {
          resolvePromise(output)
          return
        }
        const failure = formatClaudeCommandExitError({
          output,
          code,
          missingCli: Boolean(interactiveLogin && hostClaudeCommand === 'claude')
        })
        let reason = typeof relayExitCode === 'string' ? relayExitCode : loginFailureReason(output)
        if (configDir.wslDistro && code === 127) {
          reason = /env: [\u2018']?claude[\u2019']?: No such file or directory/i.test(output)
            ? 'cli_missing'
            : 'unknown'
        }
        rejectPromise(withSignInReason(failure, reason))
      })
    }

    timeout = setTimeout(() => {
      killChild(() =>
        settle(() =>
          rejectPromise(
            Object.assign(new HostCopyError('claudeSignInTimedOut'), { signInOutcome: 'timeout' })
          )
        )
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

function claudeMissingError(command: string): Error {
  const windowsOnly = windowsOnlyCliMessage(command, 'Claude')
  return windowsOnly
    ? withSignInReason(new Error(windowsOnly), 'cli_missing')
    : new HostCopyError('claudeCliNotFound')
}

type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

function resolveClaudeInvocation(
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeCommand: string,
  options: ClaudeCommandOptions | undefined,
  chatBase: Record<string, string> | null,
  networkKeys: string[]
): ClaudeSpawnConfig {
  const { browser, networkProxySettings } = options ?? {}
  const inheritedEnv = chatBase
    ? withSignInNetwork(process.env, chatBase, process.platform, networkKeys)
    : { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv)
  const loginEnv = (overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    overlayEnvironmentVariables(inheritedEnv, overrides, process.platform)
  return interactiveLogin
    ? {
        command: interactiveLogin.command,
        args: interactiveLogin.args,
        env: withCliRuntimeOnPath(
          hostClaudeCommand,
          loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
        ),
        windowsVerbatimArguments: false
      }
    : configDir.linuxPath && configDir.wslDistro
      ? {
          // The distro's login shell finds Claude installed through nvm or mise.
          command: resolveWslExecutablePath(),
          args: buildWslExecArgs(configDir.wslDistro, [
            '/bin/sh',
            '-c',
            buildWslLoginShellCommand(wslClaudeCommand(configDir.linuxPath, args, browser))
          ]),
          env: inheritedEnv,
          windowsVerbatimArguments: false
        }
      : process.platform === 'win32'
        ? {
            command: process.env.ComSpec ?? 'cmd.exe',
            args: [buildWindowsCmdShimCommandLine(hostClaudeCommand, args)],
            env: withCliRuntimeOnPath(
              hostClaudeCommand,
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: true
          }
        : {
            command: hostClaudeCommand,
            args,
            env: withCliRuntimeOnPath(
              hostClaudeCommand,
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: false
          }
}
