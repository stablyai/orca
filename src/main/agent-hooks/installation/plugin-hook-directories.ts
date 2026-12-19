import { realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'

export type PluginHookAgent = 'opencode' | 'pi' | 'omp' | 'prime-agent'

export type PluginHookLocations = {
  homeDir?: string
  openCodeConfigDir?: string
  env?: NodeJS.ProcessEnv
  launchSettings?: AgentLaunchProfileSettings
}

export const AGENT_DIR_MAX_LENGTH = 32_768
export type PluginHookDirectoryPolicy = {
  platform?: NodeJS.Platform
  validateAgentDir?: (value: string | undefined, home: string) => string | null
  validateOmpConfigDir?: (value: string | undefined, home: string) => string | null
  onInvalid?: () => void
}
const PI_HOMES: readonly { agent: PluginHookAgent; dir: string; envVar: string }[] = [
  { agent: 'pi', dir: '.pi', envVar: 'PI_CODING_AGENT_DIR' },
  { agent: 'omp', dir: '.omp', envVar: 'PI_CODING_AGENT_DIR' },
  { agent: 'prime-agent', dir: '.prime', envVar: 'PRIME_AGENT_CODING_AGENT_DIR' }
]
const SHELL_STARTUP_ENV_KEYS = [
  'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'XDG_CONFIG_HOME'
] as const

type ShellStartupEnv = Partial<Record<(typeof SHELL_STARTUP_ENV_KEYS)[number], string[]>>

function usableAgentDir(value: string | undefined, home: string): string | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > AGENT_DIR_MAX_LENGTH || trimmed.includes('\0')) {
    return null
  }
  const expanded = expandLeadingHomePath(trimmed, home)
  if (expanded.length > AGENT_DIR_MAX_LENGTH || !isAbsolute(expanded)) {
    return null
  }
  return resolve(expanded)
}

function usableOmpConfigDir(value: string | undefined, home: string): string | null {
  const trimmed = value?.trim()
  if (
    !trimmed ||
    trimmed.length > AGENT_DIR_MAX_LENGTH ||
    trimmed.includes('\0') ||
    isAbsolute(trimmed) ||
    /^[a-z]:/i.test(trimmed) ||
    trimmed.split(/[\\/]/).includes('..')
  ) {
    return null
  }
  return resolve(home, trimmed, 'agent')
}

async function canonicalPathKey(path: string): Promise<string> {
  const canonical = await realpath(path).catch(() => resolve(path))
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

async function dedupeByCanonicalPath<T>(
  items: readonly T[],
  pathOf: (item: T) => string
): Promise<T[]> {
  if (items.length <= 1) {
    return [...items]
  }
  const keys = await Promise.all(items.map((item) => canonicalPathKey(pathOf(item))))
  const claimed = new Set<string>()
  return items.filter((_, index) => {
    if (claimed.has(keys[index])) {
      return false
    }
    claimed.add(keys[index])
    return true
  })
}

function readLaunchEnvValues(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform?: NodeJS.Platform
): readonly (string | undefined)[] {
  if (platform !== 'win32') {
    return [env[name]]
  }
  const upper = name.toUpperCase()
  return Object.entries(env)
    .filter(([key]) => key.toUpperCase() === upper)
    .map(([, value]) => value)
}

function collectOpenCodeConfigDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  shellEnv: ShellStartupEnv,
  locations: PluginHookLocations,
  policy?: PluginHookDirectoryPolicy
): string[] {
  if (locations.openCodeConfigDir !== undefined) {
    return [locations.openCodeConfigDir]
  }
  const validateDir = policy?.validateAgentDir ?? usableAgentDir
  const candidates = [resolveOpenCodeConfigDirectory(env, home)]
  const addXdg = (value: string | undefined): void => {
    const xdg = validateDir(value, home)
    if (xdg) {
      candidates.push(resolveOpenCodeConfigDirectory({ ...env, XDG_CONFIG_HOME: xdg }, home))
    } else if (policy?.onInvalid && value?.trim()) {
      policy.onInvalid()
    }
  }
  if (locations.launchSettings) {
    for (const agent of ['opencode', 'opencode2'] as const) {
      const launchEnv = resolveTuiAgentLaunchEnv(agent, locations.launchSettings, policy?.platform)
      for (const value of readLaunchEnvValues(launchEnv, 'XDG_CONFIG_HOME', policy?.platform)) {
        addXdg(value)
      }
    }
  }
  for (const value of shellEnv.XDG_CONFIG_HOME ?? []) {
    addXdg(value)
  }
  return candidates
}

// Default agent homes claim their extensions dir first; relocated overrides deduplicate by
// canonical path so symlinks and shared PI_CODING_AGENT_DIR targets are never unlinked twice.
function collectPiAgentExtensionDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  shellEnv: ShellStartupEnv,
  launchSettings: AgentLaunchProfileSettings | undefined,
  policy?: PluginHookDirectoryPolicy
): { agent: PluginHookAgent; dir: string }[] {
  const validateDir = policy?.validateAgentDir ?? usableAgentDir
  const validateOmp = policy?.validateOmpConfigDir ?? usableOmpConfigDir
  const candidates: { agent: PluginHookAgent; dir: string }[] = PI_HOMES.map(({ agent, dir }) => ({
    agent,
    dir: join(home, dir, 'agent', 'extensions')
  }))
  const add = (agent: PluginHookAgent, value: string | undefined, validate = validateDir): void => {
    const agentDir = validate(value, home)
    if (agentDir) {
      candidates.push({ agent, dir: join(agentDir, 'extensions') })
    } else if (policy?.onInvalid && value?.trim()) {
      policy.onInvalid()
    }
  }
  if (launchSettings) {
    for (const { agent, envVar } of PI_HOMES) {
      const launchEnv = resolveTuiAgentLaunchEnv(agent, launchSettings, policy?.platform)
      for (const value of readLaunchEnvValues(launchEnv, envVar, policy?.platform)) {
        add(agent, value)
      }
      if (agent === 'omp') {
        for (const value of readLaunchEnvValues(launchEnv, 'PI_CONFIG_DIR', policy?.platform)) {
          add('omp', value, validateOmp)
        }
      }
    }
  }
  add('pi', env.PI_CODING_AGENT_DIR)
  add('omp', env.PI_CONFIG_DIR, validateOmp)
  add('prime-agent', env.PRIME_AGENT_CODING_AGENT_DIR)
  for (const value of shellEnv.PI_CODING_AGENT_DIR ?? []) {
    add('pi', value)
  }
  for (const value of shellEnv.PI_CONFIG_DIR ?? []) {
    add('omp', value, validateOmp)
  }
  for (const value of shellEnv.PRIME_AGENT_CODING_AGENT_DIR ?? []) {
    add('prime-agent', value)
  }
  return candidates
}

function groupPiAgentExtensionDirs(
  entries: readonly { agent: PluginHookAgent; dir: string }[]
): { agent: PluginHookAgent; extensionDirs: string[] }[] {
  return PI_HOMES.map(({ agent }) => ({
    agent,
    extensionDirs: entries.filter((entry) => entry.agent === agent).map((entry) => entry.dir)
  }))
}

export function resolvePluginHookDirectoriesFromEnv(
  home: string,
  env: NodeJS.ProcessEnv,
  locations: PluginHookLocations = {},
  policy?: PluginHookDirectoryPolicy
): {
  openCodeConfigDirs: string[]
  piAgentDirs: { agent: PluginHookAgent; extensionDirs: string[] }[]
} {
  return {
    openCodeConfigDirs: collectOpenCodeConfigDirs(home, env, {}, locations, policy),
    piAgentDirs: groupPiAgentExtensionDirs(
      collectPiAgentExtensionDirs(home, env, {}, locations.launchSettings, policy)
    )
  }
}

export async function resolvePluginHookDirectories(
  home: string,
  env: NodeJS.ProcessEnv,
  locations: PluginHookLocations
): Promise<{
  openCodeConfigDirs: string[]
  piAgentDirs: { agent: PluginHookAgent; extensionDirs: string[] }[]
}> {
  const shellEnv = await readShellStartupEnvVarsAsync(
    SHELL_STARTUP_ENV_KEYS,
    home,
    env.SHELL,
    env.XDG_CONFIG_HOME
  )
  const [openCodeConfigDirs, uniquePiDirs] = await Promise.all([
    dedupeByCanonicalPath(collectOpenCodeConfigDirs(home, env, shellEnv, locations), (dir) =>
      join(dir, 'plugins')
    ),
    dedupeByCanonicalPath(
      collectPiAgentExtensionDirs(home, env, shellEnv, locations.launchSettings),
      (entry) => entry.dir
    )
  ])
  return { openCodeConfigDirs, piAgentDirs: groupPiAgentExtensionDirs(uniquePiDirs) }
}
