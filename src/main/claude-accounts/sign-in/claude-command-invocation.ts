import { buildWindowsCmdShimCommandLine } from '@orca/process-host/windows-command-line'
import { withCliRuntimeOnPath } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { WindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { resolveWslExecutablePath } from '../../wsl/execution/wsl-executable-path'
import { stripInheritedAgentSessionEnv } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  buildConfiguredProxyEnv,
  type NetworkProxySettings
} from '../../../shared/network/network-proxy'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeCommandConfig } from './claude-command-process'

export type ClaudeSpawnConfig = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  windowsVerbatimArguments: boolean
}

const CLAUDE_ROUTING_ENV_KEYS = [
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
] as const

function stripEnvKeys(
  env: NodeJS.ProcessEnv,
  keys: readonly string[],
  platform: NodeJS.Platform
): void {
  const targets = new Set(platform === 'win32' ? keys.map((key) => key.toUpperCase()) : keys)
  for (const key of Object.keys(env)) {
    if (targets.has(platform === 'win32' ? key.toUpperCase() : key)) {
      delete env[key]
    }
  }
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy.
function claudeLoginEnv(
  configDir: string | null,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): NodeJS.ProcessEnv {
  return {
    ...buildConfiguredProxyEnv(networkProxySettings),
    ...(configDir !== null ? { CLAUDE_CONFIG_DIR: configDir } : {}),
    ...(browser ? { BROWSER: browser } : {})
  }
}

function wslClaudeCommand(
  linuxPath: string,
  args: string[],
  browser: string | undefined,
  envConfigDir?: string | null
): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const effectiveConfigDir = envConfigDir === undefined ? linuxPath : envConfigDir
  const envArgs = [
    ...(effectiveConfigDir !== null
      ? [`CLAUDE_CONFIG_DIR=${quotePosixShell(effectiveConfigDir)}`]
      : []),
    ...(browser ? [`BROWSER=${quotePosixShell(browser)}`] : [])
  ]
  const unsetRouting = `unset ${CLAUDE_ROUTING_ENV_KEYS.join(' ')};`
  const run = envArgs.length > 0 ? `exec env ${envArgs.join(' ')} ${claude}` : `exec ${claude}`
  if (!browser) {
    return `${unsetRouting} ${run}`
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `${unsetRouting} chmod 700 ${helper}; ${run}`
}

export function resolveClaudeInvocation(
  args: string[],
  configDir: ClaudeCommandConfig,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  hostClaudeCommand: () => string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): ClaudeSpawnConfig {
  const inheritedEnv = { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv)
  const effectiveHostConfigDir =
    configDir.envConfigDir === undefined ? configDir.windowsPath : configDir.envConfigDir
  stripEnvKeys(
    inheritedEnv,
    effectiveHostConfigDir === null
      ? [...CLAUDE_ROUTING_ENV_KEYS, 'CLAUDE_CONFIG_DIR']
      : CLAUDE_ROUTING_ENV_KEYS,
    process.platform
  )
  const loginEnv = (overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    overlayEnvironmentVariables(inheritedEnv, overrides, process.platform)
  if (interactiveLogin) {
    return {
      command: interactiveLogin.command,
      args: interactiveLogin.args,
      env: withCliRuntimeOnPath(
        hostClaudeCommand(),
        loginEnv(claudeLoginEnv(effectiveHostConfigDir, browser, networkProxySettings))
      ),
      windowsVerbatimArguments: false
    }
  }
  if (configDir.linuxPath && configDir.wslDistro) {
    return {
      // The distro's login shell finds Claude installed through nvm or mise.
      command: resolveWslExecutablePath(),
      args: buildWslExecArgs(configDir.wslDistro, [
        '/bin/sh',
        '-c',
        buildWslLoginShellCommand(
          wslClaudeCommand(configDir.linuxPath, args, browser, configDir.envConfigDir)
        )
      ]),
      env: inheritedEnv,
      windowsVerbatimArguments: false
    }
  }
  const env = withCliRuntimeOnPath(
    hostClaudeCommand(),
    loginEnv(claudeLoginEnv(effectiveHostConfigDir, browser, networkProxySettings))
  )
  return process.platform === 'win32'
    ? {
        command: process.env.ComSpec ?? 'cmd.exe',
        args: [buildWindowsCmdShimCommandLine(hostClaudeCommand(), args)],
        env,
        windowsVerbatimArguments: true
      }
    : {
        command: hostClaudeCommand(),
        args,
        env,
        windowsVerbatimArguments: false
      }
}
