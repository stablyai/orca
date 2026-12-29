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
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import {
  isSpawnEnoent,
  isWindowsOnlyAgentCommand,
  windowsOnlyCliMessage
} from '../../codex-cli/windows-only-agent-cli'
import { applyClaudeEnvPatch } from '../runtime-auth/environment'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import { terminateClaudeProcess } from './claude-login-process-termination'
import { stripInheritedAgentSessionEnv } from '#shared/agent-launch/startup/parent-agent-session-env'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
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

// A cut can split a URL or key, which redaction would then miss; drop that partial word.
function keepOutputTail(text: string): string {
  if (text.length <= MAX_COMMAND_OUTPUT_CHARS) {
    return text
  }
  const cutIndex = text.length - MAX_COMMAND_OUTPUT_CHARS
  const tail = text.slice(cutIndex)
  return /\s/.test(text[cutIndex - 1]) ? tail : tail.replace(/^\S+/, '')
}

export async function runClaudeCommandProcess(
  args: string[],
  configDir: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
): Promise<string> {
  const isWindowsHostInteractiveLogin =
    process.platform === 'win32' &&
    configDir.linuxPath === null &&
    configDir.wslDistro === null &&
    args[0] === 'auth' &&
    args[1] === 'login'
  if (options?.signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  const initialLoginBaseline = isWindowsHostInteractiveLogin
    ? await captureClaudeLoginBaseline(configDir.windowsPath)
    : null
  if (options?.signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  // A packaged app merges only PATH from the login shell; sign-in needs the profile's other variables.
  const baseEnv =
    process.platform !== 'win32' && configDir.linuxPath === null && configDir.wslDistro === null
      ? await resolveLoginShellEnvironment({ refreshAfterMs: 10_000 })
      : process.env
  if (options?.signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  return new Promise((resolvePromise, rejectPromise) => {
    // WSL launches never need the host binary, so resolve it lazily.
    let cachedHostClaudeCommand: string | null = null
    const hostClaudeCommand = (): string => {
      if (cachedHostClaudeCommand) {
        return cachedHostClaudeCommand
      }
      const resolved = resolveClaudeCommand()
      // A Windows-only result is never kept, so a later WSL install is found by the next resolve.
      if (!isWindowsOnlyAgentCommand(resolved)) {
        cachedHostClaudeCommand = resolved
      }
      return resolved
    }
    // The visible-console wrapper relays the login PID so termination reaches it.
    const interactiveLogin = isWindowsHostInteractiveLogin
      ? buildWindowsHostInteractiveLoginSpawn(hostClaudeCommand(), args)
      : null
    const spawnConfig = resolveClaudeInvocation(
      baseEnv,
      args,
      configDir,
      interactiveLogin,
      hostClaudeCommand,
      options?.browser,
      options?.networkProxySettings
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
    const completesOnExit = isWindowsHostInteractiveLogin
    const completionEvent = completesOnExit ? 'exit' : 'close'
    let settled = false
    let output = ''
    let errorOutput = ''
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
      stderr?.off('data', appendErrorOutput)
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
      output = keepOutputTail(`${output}${chunk.toString()}`)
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
    const appendErrorOutput = (chunk: Buffer): void => {
      errorOutput = keepOutputTail(`${errorOutput}${chunk.toString()}`)
    }
    const onAbort = (): void => {
      killChild(() => settle(() => rejectPromise(new Error('Claude sign-in was cancelled.'))))
    }
    const onError = (error: Error): void => {
      if (!terminationPending) {
        let failure = error
        if (isSpawnEnoent(error)) {
          const windowsOnly = windowsOnlyCliMessage(spawnConfig.command, 'Claude')
          if (windowsOnly) {
            failure = new Error(windowsOnly)
          } else if (spawnConfig.command === 'claude') {
            failure = new HostCopyError('claudeCliNotFound')
          }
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
      const code = relayExitCode ?? exitEventCode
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
          stderr: errorOutput,
          code,
          missingCli: Boolean(interactiveLogin && hostClaudeCommand() === 'claude')
        })
        console.warn(
          '[claude-accounts] Claude sign-in command failed:',
          `exit ${code}: ${failure.message}`
        )
        rejectPromise(failure)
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
    stderr?.on('data', appendErrorOutput)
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

type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

function resolveClaudeInvocation(
  baseEnv: NodeJS.ProcessEnv,
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeCommand: () => string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): ClaudeSpawnConfig {
  const inheritedEnv = { ...baseEnv }
  stripInheritedAgentSessionEnv(inheritedEnv)
  // An inherited Claude login would stand in for the account being signed in.
  applyClaudeEnvPatch(inheritedEnv, {}, { stripAuthEnv: true, platform: process.platform })
  // With a refresh token, Claude redeems it instead of opening the browser.
  for (const key of Object.keys(inheritedEnv)) {
    const normalized = process.platform === 'win32' ? key.toUpperCase() : key
    if (normalized === 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN') {
      delete inheritedEnv[key]
    }
  }
  const loginEnv = (overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    overlayEnvironmentVariables(inheritedEnv, overrides, process.platform)
  return interactiveLogin
    ? {
        command: interactiveLogin.command,
        args: interactiveLogin.args,
        env: withCliRuntimeOnPath(
          hostClaudeCommand(),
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
            args: [buildWindowsCmdShimCommandLine(hostClaudeCommand(), args)],
            env: withCliRuntimeOnPath(
              hostClaudeCommand(),
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: true
          }
        : {
            command: hostClaudeCommand(),
            args,
            env: withCliRuntimeOnPath(
              hostClaudeCommand(),
              loginEnv(claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings))
            ),
            windowsVerbatimArguments: false
          }
}
