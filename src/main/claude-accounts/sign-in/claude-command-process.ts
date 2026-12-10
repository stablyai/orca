import { spawnProcess } from '@orca/process-host'
import { buildWindowsCmdShimCommandLine } from '@orca/process-host/windows-command-line'
import { withCliRuntimeOnPath } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  buildWindowsHostInteractiveLoginSpawn,
  type WindowsHostInteractiveLoginSpawn
} from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { resolveClaudeCommand } from '../../codex-cli/command'
import {
  isSpawnEnoent,
  isWindowsOnlyAgentCommand,
  windowsOnlyCliMessage
} from '../../codex-cli/windows-only-agent-cli'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import { terminateClaudeProcess } from './claude-login-process-termination'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  buildConfiguredProxyEnv,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import { createCommandOutputTail } from './claude-command-output-tail'
import { CLAUDE_CLI_NOT_FOUND_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'

const MAX_COMMAND_OUTPUT_CHARS = 4_000
const CLAUDE_AUTH_DENIED_PATTERN =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

export type ClaudeCommandConfig = {
  windowsPath: string
  linuxPath: string | null
  wslDistro: string | null
}

export type ClaudeCommandOptions = {
  signal?: AbortSignal
  keepStdinOpen?: boolean
  /** BROWSER for Claude, as Claude's own host sees the path. */
  browser?: string
  onStdout?: (text: string) => void
  /** Requires `keepStdinOpen`. */
  onStdin?: (send: (text: string) => void) => void
  networkProxySettings?: NetworkProxySettings
}

export function runClaudeCommandProcess(
  args: string[],
  configDir: ClaudeCommandConfig,
  timeoutMs: number,
  options?: ClaudeCommandOptions
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const isWindowsHostInteractiveLogin =
      process.platform === 'win32' &&
      configDir.linuxPath === null &&
      configDir.wslDistro === null &&
      args[0] === 'auth' &&
      args[1] === 'login'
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
    const completesOnExit =
      process.platform === 'win32' &&
      configDir.linuxPath === null &&
      configDir.wslDistro === null &&
      args[0] === 'auth' &&
      args[1] === 'login'
    const completionEvent = completesOnExit ? 'exit' : 'close'
    let settled = false
    // The text shown is decoded once from these bytes; `output` only feeds the ASCII pattern.
    let output = ''
    const outputTail = createCommandOutputTail()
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
      outputTail.append(chunk)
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
          resolvePromise(outputTail.decode())
          return
        }
        const trimmedOutput = outputTail.decode().trim()
        // A bare name means no install was found; the console that said so has already closed.
        rejectPromise(
          new Error(
            trimmedOutput
              ? `Claude command failed: ${trimmedOutput}`
              : interactiveLogin && hostClaudeCommand() === 'claude'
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

type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy.
function claudeLoginEnv(
  configDir: string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): NodeJS.ProcessEnv {
  return {
    ...buildConfiguredProxyEnv(networkProxySettings),
    CLAUDE_CONFIG_DIR: configDir,
    ...(browser ? { BROWSER: browser } : {})
  }
}

function wslClaudeCommand(linuxPath: string, args: string[], browser: string | undefined): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const configDir = `CLAUDE_CONFIG_DIR=${quotePosixShell(linuxPath)}`
  if (!browser) {
    return `exec env ${configDir} ${claude}`
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `chmod 700 ${helper}; exec env ${configDir} BROWSER=${helper} ${claude}`
}

function resolveClaudeInvocation(
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeCommand: () => string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): ClaudeSpawnConfig {
  const inheritedEnv = { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv)
  const spawnConfig = interactiveLogin
    ? {
        command: interactiveLogin.command,
        args: interactiveLogin.args,
        env: withCliRuntimeOnPath(hostClaudeCommand(), {
          ...inheritedEnv,
          ...claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings)
        }),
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
            env: withCliRuntimeOnPath(hostClaudeCommand(), {
              ...inheritedEnv,
              ...claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings)
            }),
            windowsVerbatimArguments: true
          }
        : {
            command: hostClaudeCommand(),
            args,
            env: withCliRuntimeOnPath(hostClaudeCommand(), {
              ...inheritedEnv,
              ...claudeLoginEnv(configDir.windowsPath, browser, networkProxySettings)
            }),
            windowsVerbatimArguments: false
          }
  return spawnConfig
}
