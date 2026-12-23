import { buildWindowsCmdShimCommandLine } from '@orca/process-host/windows-command-line'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import type { WindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../shared/shell/launch/environment-overlay'
import {
  PROXY_ENVIRONMENT_KEYS,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import { structuredAgentCommandPlan } from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { resolvePathEnvKey } from '../../pty/environment/windows-path-segment-merge'
import { appendAgentFallbackDirsToChildPath } from '../../managed-agent-cli/managed-agent-cli-registry'
import { isAgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveStructuredAgentCommandAsync } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  configuredProxyEnvForScrubbedOverride,
  extractExplicitProxyEnv,
  overriddenGlobalProxyEnvKeys,
  readExplicitAgentDefaultEnv,
  scrubOverriddenProxyEnv
} from '../../runtime/agent-session/environment/structured-agent-launch-env'

import { claudeSubcommandPrefixArgs } from './claude-command-prefix-args'
export {
  claudeAgentTeamsPrefixArgs,
  claudeSubcommandPrefixArgs
} from './claude-command-prefix-args'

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
  agentCommandOverride?: string
  agentEnv?: Readonly<Record<string, string>>
}

export type HostClaudeInvocation = {
  command: string
  prefixArgs: string[]
  isExplicitOverride: boolean
}

export type ClaudeLoginSettings = NetworkProxySettings &
  Partial<Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'>>

// Allowlist only transport/PATH variables so gateway API keys or provider flags never hijack OAuth sign-in.
const CLAUDE_LOGIN_ALLOWED_UPPER_ENV_KEYS = new Set([
  ...PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()),
  'PATH',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
])

const WINDOWS_ABSOLUTE_OR_UNC_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/

export function pickClaudeLoginAgentEnv(
  agentEnv: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  if (!agentEnv) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(agentEnv).filter(([key]) =>
      CLAUDE_LOGIN_ALLOWED_UPPER_ENV_KEYS.has(key.toUpperCase())
    )
  )
}

export function buildClaudeLoginCommandOptions(
  settings: ClaudeLoginSettings,
  options?: ClaudeCommandOptions
): ClaudeCommandOptions {
  const { httpProxyUrl, httpProxyBypassRules } = settings
  const agentCommandOverride = settings.agentCmdOverrides?.claude
  const agentEnv = pickClaudeLoginAgentEnv(readExplicitAgentDefaultEnv('claude', settings))
  return {
    ...options,
    networkProxySettings: { httpProxyUrl, httpProxyBypassRules },
    ...(agentCommandOverride?.trim() ? { agentCommandOverride } : {}),
    ...(Object.keys(agentEnv).length > 0 ? { agentEnv } : {})
  }
}

export function formatClaudeCommandOverrideError(error: unknown): unknown {
  if (isAgentSessionPreSpawnError(error) && error.reason === 'agentCommandNotRunnable') {
    return new Error(
      `${error.message}. Update Settings -> Agents -> Claude Code -> Command to a runnable executable name or absolute path (optional arguments allowed; shell syntax like VAR=... or $VAR and relative paths are not supported), or clear it to use stock claude.`
    )
  }
  return error
}

function applyManagedFallbackPathToEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): void {
  const pathKey = resolvePathEnvKey(env, platform)
  const carrier: Record<string, string> =
    typeof env[pathKey] === 'string' ? { [pathKey]: env[pathKey] } : {}
  appendAgentFallbackDirsToChildPath(carrier, platform, { includeCodexAppFallback: false })
  if (carrier[pathKey] !== undefined) {
    env[pathKey] = carrier[pathKey]
  }
  if (carrier.ORCA_MANAGED_AGENT_PATH !== undefined) {
    env.ORCA_MANAGED_AGENT_PATH = carrier.ORCA_MANAGED_AGENT_PATH
  }
}

/** Returns PATH with Orca's managed agent fallback dirs appended last (matching terminal spawns). */
export function pathWithManagedAgentFallbacks(
  configuredPath: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const env: NodeJS.ProcessEnv = configuredPath !== undefined ? { PATH: configuredPath } : {}
  applyManagedFallbackPathToEnv(env, platform)
  return readEnvironmentVariable(env, 'PATH', platform) ?? configuredPath
}

export async function resolveClaudeCommandOverrideAsync(
  override: string,
  agentEnv: Readonly<Record<string, string>> | undefined,
  signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform
): Promise<HostClaudeInvocation> {
  if (signal?.aborted) {
    throw new Error('Claude sign-in was cancelled.')
  }
  const rawSafeEnv = pickClaudeLoginAgentEnv(agentEnv)
  const normalizedEnv =
    platform === 'win32' ? overlayEnvironmentVariables({}, rawSafeEnv, platform) : rawSafeEnv
  const configuredPath = readEnvironmentVariable(normalizedEnv, 'PATH', platform)
  const lookupPath = pathWithManagedAgentFallbacks(configuredPath, platform)
  // Fail closed: any non-empty Command override must resolve as a runnable program instead of silently running stock claude.
  const resolved = await waitForPromiseWithSignal(
    resolveStructuredAgentCommandAsync(
      'claude',
      {
        agentCmdOverrides: { claude: override },
        ...(Object.keys(normalizedEnv).length > 0
          ? { agentDefaultEnv: { claude: normalizedEnv } }
          : {})
      },
      {
        platform,
        ...(lookupPath !== undefined ? { pathEnv: lookupPath } : {}),
        ...(signal ? { signal } : {})
      }
    ),
    signal
  ).catch((error: unknown) => {
    if (signal?.aborted) {
      throw new Error('Claude sign-in was cancelled.')
    }
    throw formatClaudeCommandOverrideError(error)
  })
  return {
    command: resolved.command,
    prefixArgs: claudeSubcommandPrefixArgs(resolved.command, resolved.prefixArgs, platform),
    isExplicitOverride: true
  }
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy and transport env.
export function claudeHostLoginEnv(
  inheritedEnv: NodeJS.ProcessEnv,
  configDir: string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined,
  agentEnv: Readonly<Record<string, string>> | undefined
): NodeJS.ProcessEnv {
  const safeAgentEnv = pickClaudeLoginAgentEnv(agentEnv)
  const hasAgentEnv = Object.keys(safeAgentEnv).length > 0
  const base = { ...inheritedEnv }
  if (hasAgentEnv) {
    scrubOverriddenProxyEnv(base, safeAgentEnv, process.platform)
  }
  const proxyEnv = configuredProxyEnvForScrubbedOverride(networkProxySettings, [
    hasAgentEnv ? safeAgentEnv : undefined
  ])
  const agentOverlay = overlayEnvironmentVariables(proxyEnv, safeAgentEnv, process.platform)
  const overrides = overlayEnvironmentVariables(
    agentOverlay,
    {
      CLAUDE_CONFIG_DIR: configDir,
      ...(browser ? { BROWSER: browser } : {})
    },
    process.platform
  )
  const merged = overlayEnvironmentVariables(base, overrides, process.platform)
  // Append Orca's managed agent folders last on PATH so wrappers like `hicc run claude` find managed Claude.
  applyManagedFallbackPathToEnv(merged, process.platform)
  return merged
}

function quoteWslPrefixArg(token: string): string {
  return token.startsWith('~/')
    ? `"$HOME"/${quotePosixShell(token.slice(2))}`
    : quotePosixShell(token)
}

export function wslClaudeCommand(
  linuxPath: string,
  args: string[],
  browser: string | undefined,
  options?: Pick<ClaudeCommandOptions, 'agentCommandOverride' | 'agentEnv'>
): string {
  const override = options?.agentCommandOverride?.trim() ?? ''
  let program = 'claude'
  let prefixArgs: string[] = []
  if (override) {
    const plan = structuredAgentCommandPlan(override, 'linux')
    const invalidLinuxProgram =
      !plan ||
      WINDOWS_ABSOLUTE_OR_UNC_PATH_RE.test(plan.program) ||
      plan.program.includes('\\') ||
      (plan.program.includes('/') && !plan.program.startsWith('/'))
    if (invalidLinuxProgram) {
      throw new Error(
        'the claude Command setting is not a runnable WSL Linux program. Update Settings -> Agents -> Claude Code -> Command to a Linux executable name or absolute Linux path (shell syntax, Windows paths, and relative paths are not supported for WSL sign-in), or clear it to use stock claude.'
      )
    }
    program = plan.program
    prefixArgs = claudeSubcommandPrefixArgs(plan.program, plan.prefixArgs, 'linux')
  }
  // WSL keeps the guest's own proxy env (a Windows loopback proxy cannot be reached from NAT WSL2);
  // forward only explicit agentDefaultEnv.claude proxy overrides and unset their shadowed aliases.
  const agentProxyEnv = extractExplicitProxyEnv(pickClaudeLoginAgentEnv(options?.agentEnv))
  const unsetArgs = overriddenGlobalProxyEnvKeys(agentProxyEnv, undefined, 'linux').flatMap(
    (key) => ['-u', key]
  )
  const envAssignments = [
    ...Object.entries(agentProxyEnv).map(([key, value]) => `${key}=${quotePosixShell(value)}`),
    `CLAUDE_CONFIG_DIR=${quotePosixShell(linuxPath)}`,
    ...(browser ? [`BROWSER=${quotePosixShell(browser)}`] : [])
  ]
  const quotedArgv = [
    quotePosixShell(program),
    ...prefixArgs.map(quoteWslPrefixArg),
    ...args.map(quotePosixShell)
  ]
  const execLine = ['exec', 'env', ...unsetArgs, ...envAssignments, ...quotedArgv].join(' ')
  if (!browser) {
    return execLine
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  return `chmod 700 ${quotePosixShell(browser)}; ${execLine}`
}

export type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

export function buildWslClaudeSpawnArgs(
  wslDistro: string,
  linuxPath: string,
  args: string[],
  browser: string | undefined,
  options?: Pick<ClaudeCommandOptions, 'agentCommandOverride' | 'agentEnv'>
): string[] {
  return buildWslExecArgs(wslDistro, [
    '/bin/sh',
    '-c',
    buildWslLoginShellCommand(wslClaudeCommand(linuxPath, args, browser, options))
  ])
}

export function buildHostClaudeSpawnConfig(
  invocation: HostClaudeInvocation,
  args: string[],
  env: NodeJS.ProcessEnv,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null
): ClaudeSpawnConfig {
  if (interactiveLogin) {
    return {
      command: interactiveLogin.command,
      args: interactiveLogin.args,
      env,
      windowsVerbatimArguments: false
    }
  }
  const fullArgs = [...invocation.prefixArgs, ...args]
  return process.platform === 'win32'
    ? {
        command: process.env.ComSpec ?? 'cmd.exe',
        args: [buildWindowsCmdShimCommandLine(invocation.command, fullArgs)],
        env,
        windowsVerbatimArguments: true
      }
    : { command: invocation.command, args: fullArgs, env, windowsVerbatimArguments: false }
}
