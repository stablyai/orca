import { realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'

export type PluginHookAgent = 'opencode' | 'pi' | 'omp' | 'prime-agent'

export type PluginHookLocations = {
  homeDir?: string
  openCodeConfigDir?: string
  env?: NodeJS.ProcessEnv
  launchSettings?: AgentLaunchProfileSettings
}

const AGENT_DIR_MAX_LENGTH = 32_768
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

async function resolveOpenCodeConfigDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  shellEnv: ShellStartupEnv,
  locations: PluginHookLocations
): Promise<string[]> {
  if (locations.openCodeConfigDir !== undefined) {
    return [locations.openCodeConfigDir]
  }
  const candidates = [resolveOpenCodeConfigDirectory(env, home)]
  const addXdg = (value: string | undefined): void => {
    const xdg = usableAgentDir(value, home)
    if (xdg) {
      candidates.push(resolveOpenCodeConfigDirectory({ ...env, XDG_CONFIG_HOME: xdg }, home))
    }
  }
  if (locations.launchSettings) {
    for (const agent of ['opencode', 'opencode2'] as const) {
      addXdg(
        readEnvironmentVariable(
          resolveTuiAgentLaunchEnv(agent, locations.launchSettings),
          'XDG_CONFIG_HOME'
        )
      )
    }
  }
  for (const value of shellEnv.XDG_CONFIG_HOME ?? []) {
    addXdg(value)
  }
  return dedupeByCanonicalPath(candidates, (dir) => join(dir, 'plugins'))
}

// Default agent homes claim their extensions dir first; relocated overrides deduplicate by
// canonical path so symlinks and shared PI_CODING_AGENT_DIR targets are never unlinked twice.
async function resolvePiAgentExtensionDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  shellEnv: ShellStartupEnv,
  launchSettings: AgentLaunchProfileSettings | undefined
): Promise<{ agent: PluginHookAgent; extensionDirs: string[] }[]> {
  const candidates: { agent: PluginHookAgent; dir: string }[] = PI_HOMES.map(({ agent, dir }) => ({
    agent,
    dir: join(home, dir, 'agent', 'extensions')
  }))
  const add = (agent: PluginHookAgent, agentDir: string | null): void => {
    if (agentDir) {
      candidates.push({ agent, dir: join(agentDir, 'extensions') })
    }
  }
  if (launchSettings) {
    for (const { agent, envVar } of PI_HOMES) {
      const launchEnv = resolveTuiAgentLaunchEnv(agent, launchSettings)
      add(agent, usableAgentDir(readEnvironmentVariable(launchEnv, envVar), home))
      if (agent === 'omp') {
        add('omp', usableOmpConfigDir(readEnvironmentVariable(launchEnv, 'PI_CONFIG_DIR'), home))
      }
    }
  }
  add('pi', usableAgentDir(readEnvironmentVariable(env, 'PI_CODING_AGENT_DIR'), home))
  add('omp', usableOmpConfigDir(readEnvironmentVariable(env, 'PI_CONFIG_DIR'), home))
  add(
    'prime-agent',
    usableAgentDir(readEnvironmentVariable(env, 'PRIME_AGENT_CODING_AGENT_DIR'), home)
  )
  for (const value of shellEnv.PI_CODING_AGENT_DIR ?? []) {
    add('pi', usableAgentDir(value, home))
  }
  for (const value of shellEnv.PI_CONFIG_DIR ?? []) {
    add('omp', usableOmpConfigDir(value, home))
  }
  for (const value of shellEnv.PRIME_AGENT_CODING_AGENT_DIR ?? []) {
    add('prime-agent', usableAgentDir(value, home))
  }

  const unique = await dedupeByCanonicalPath(candidates, (entry) => entry.dir)
  return PI_HOMES.map(({ agent }) => ({
    agent,
    extensionDirs: unique.filter((entry) => entry.agent === agent).map((entry) => entry.dir)
  }))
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
    readEnvironmentVariable(env, 'SHELL'),
    readEnvironmentVariable(env, 'XDG_CONFIG_HOME')
  )
  const [openCodeConfigDirs, piAgentDirs] = await Promise.all([
    resolveOpenCodeConfigDirs(home, env, shellEnv, locations),
    resolvePiAgentExtensionDirs(home, env, shellEnv, locations.launchSettings)
  ])
  return { openCodeConfigDirs, piAgentDirs }
}
