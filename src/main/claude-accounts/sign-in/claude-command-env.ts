import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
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

export function prepareInheritedClaudeLoginEnv(
  clearConfigDir: boolean,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const inheritedEnv = { ...process.env }
  stripInheritedAgentSessionEnv(inheritedEnv, { platform })
  stripEnvKeys(
    inheritedEnv,
    clearConfigDir ? [...CLAUDE_ROUTING_ENV_KEYS, 'CLAUDE_CONFIG_DIR'] : CLAUDE_ROUTING_ENV_KEYS,
    platform
  )
  return inheritedEnv
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy.
export function claudeLoginEnv(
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

export function wslClaudeCommand(
  linuxPath: string,
  args: string[],
  browser: string | undefined
): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const envArgs = [
    `CLAUDE_CONFIG_DIR=${quotePosixShell(linuxPath)}`,
    ...(browser ? [`BROWSER=${quotePosixShell(browser)}`] : [])
  ]
  const run = `exec env ${envArgs.join(' ')} ${claude}`
  if (!browser) {
    return run
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `chmod 700 ${helper}; ${run}`
}
