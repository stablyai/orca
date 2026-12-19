import { posix } from 'node:path'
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
  browser: string | undefined,
  envConfigDir?: string | null
): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const effectiveConfigDir = envConfigDir === undefined ? linuxPath : envConfigDir
  const unsetKeys =
    effectiveConfigDir === null
      ? [...CLAUDE_ROUTING_ENV_KEYS, 'CLAUDE_CONFIG_DIR']
      : CLAUDE_ROUTING_ENV_KEYS
  const envArgs = [
    ...(effectiveConfigDir !== null
      ? [`CLAUDE_CONFIG_DIR=${quotePosixShell(effectiveConfigDir)}`]
      : []),
    ...(browser ? [`BROWSER=${quotePosixShell(browser)}`] : [])
  ]
  const unsetRouting = `unset ${unsetKeys.join(' ')};`
  const run = envArgs.length > 0 ? `exec env ${envArgs.join(' ')} ${claude}` : `exec ${claude}`
  if (!browser) {
    return `${unsetRouting} ${run}`
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `${unsetRouting} chmod 700 ${helper}; ${run}`
}

export function resolveWslSystemDefaultConfigDir(
  distro: string,
  home: string,
  raw: string | null
): { linuxPath: string; envConfigDir: string | null } {
  if (raw === null) {
    throw new Error(
      `WSL ${distro}: could not read the shell environment for System default sign-in.`
    )
  }
  if (raw.trim() === '') {
    return { linuxPath: posix.join(home, '.claude'), envConfigDir: null }
  }
  if (raw.includes('\n') || raw.includes('\r')) {
    throw new Error(`WSL ${distro}: CLAUDE_CONFIG_DIR contains a line break.`)
  }
  const resolved = raw.startsWith('~/')
    ? posix.join(home, raw.slice(2))
    : raw === '~'
      ? home
      : raw.startsWith('/')
        ? posix.normalize(raw)
        : null
  if (!resolved) {
    throw new Error(`WSL ${distro}: CLAUDE_CONFIG_DIR must be an absolute path.`)
  }
  return { linuxPath: resolved, envConfigDir: raw }
}
