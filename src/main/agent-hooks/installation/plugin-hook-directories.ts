import { realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'

import type { pluginAgents } from './managed-agent-hook-status-report'
import { isAgentStatusHooksEnabledForAgent as enabled } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { ManagedHookSettings } from './managed-agent-hook-controls'
export type PluginHookAgent = (typeof pluginAgents)[number]

export type PluginHookLocations = {
  homeDir?: string
  openCodeConfigDir?: string
  env?: NodeJS.ProcessEnv
  launchSettings?: NonNullable<ManagedHookSettings>
  agents?: readonly string[]
}

const AGENT_DIR_MAX_LENGTH = 32_768
const WINDOWS_ABS_RE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/])/i
export type PluginHookReaderContext = { platform: NodeJS.Platform; invalid: boolean }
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

export function usableAgentDir(
  value: string | undefined,
  home: string,
  platform?: NodeJS.Platform
): string | null {
  if (platform !== undefined) {
    if (
      !value ||
      value !== value.trim() ||
      value.length > AGENT_DIR_MAX_LENGTH ||
      value.includes('\0')
    ) {
      return null
    }
    const win = platform === 'win32'
    const hasParent = (win ? value.split(/[\\/]/) : value.split('/')).includes('..')
    return !hasParent && (win ? WINDOWS_ABS_RE.test(value) : value.startsWith('/')) ? value : null
  }
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > AGENT_DIR_MAX_LENGTH || trimmed.includes('\0')) {
    return null
  }
  const expanded = expandLeadingHomePath(trimmed, home)
  return expanded.length <= AGENT_DIR_MAX_LENGTH && isAbsolute(expanded) ? resolve(expanded) : null
}

export function usableOmpConfigDir(
  value: string | undefined,
  home: string,
  platform?: NodeJS.Platform
): string | null {
  if (platform !== undefined) {
    if (
      !value ||
      value !== value.trim() ||
      value.length > AGENT_DIR_MAX_LENGTH ||
      value.includes('\0') ||
      /^[\\/]/.test(value) ||
      /^[a-z]:/i.test(value) ||
      value.split(/[\\/]/).includes('..')
    ) {
      return null
    }
    return join(home, value, 'agent')
  }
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

function forEachLaunchEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform | undefined,
  visit: (value: string | undefined) => void
): void {
  if (platform !== 'win32') {
    visit(env[name])
    return
  }
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === name) {
      visit(env[key])
    }
  }
}

function collectOpenCodeConfigDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  shellEnv: ShellStartupEnv,
  locations: PluginHookLocations,
  reader?: PluginHookReaderContext
): string[] {
  if (locations.openCodeConfigDir !== undefined) {
    return [locations.openCodeConfigDir]
  }
  const candidates = [resolveOpenCodeConfigDirectory(env, home)]
  const addXdg = (value: string | undefined): void => {
    const xdg = usableAgentDir(value, home, reader?.platform)
    if (xdg) {
      candidates.push(resolveOpenCodeConfigDirectory({ ...env, XDG_CONFIG_HOME: xdg }, home))
    } else if (reader && value) {
      reader.invalid = true
    }
  }
  if (locations.launchSettings) {
    for (const agent of ['opencode', 'opencode2'] as const) {
      const launchEnv = resolveTuiAgentLaunchEnv(agent, locations.launchSettings, reader?.platform)
      forEachLaunchEnv(launchEnv, 'XDG_CONFIG_HOME', reader?.platform, addXdg)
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
  reader?: PluginHookReaderContext
): { agent: PluginHookAgent; dir: string }[] {
  const candidates: { agent: PluginHookAgent; dir: string }[] = PI_HOMES.map(({ agent, dir }) => ({
    agent,
    dir: join(home, dir, 'agent', 'extensions')
  }))
  const add = (
    agent: PluginHookAgent,
    value: string | undefined,
    validate = usableAgentDir
  ): void => {
    const agentDir = validate(value, home, reader?.platform)
    if (agentDir) {
      candidates.push({ agent, dir: join(agentDir, 'extensions') })
    } else if (reader && value) {
      reader.invalid = true
    }
  }
  if (launchSettings) {
    for (const { agent, envVar } of PI_HOMES) {
      const launchEnv = resolveTuiAgentLaunchEnv(agent, launchSettings, reader?.platform)
      forEachLaunchEnv(launchEnv, envVar, reader?.platform, (value) => add(agent, value))
      if (agent === 'omp') {
        forEachLaunchEnv(launchEnv, 'PI_CONFIG_DIR', reader?.platform, (value) =>
          add('omp', value, usableOmpConfigDir)
        )
      }
    }
  }
  add('pi', env.PI_CODING_AGENT_DIR)
  add('omp', env.PI_CODING_AGENT_DIR)
  add('omp', env.PI_CONFIG_DIR, usableOmpConfigDir)
  add('prime-agent', env.PRIME_AGENT_CODING_AGENT_DIR)
  for (const value of shellEnv.PI_CODING_AGENT_DIR ?? []) {
    add('pi', value)
    add('omp', value)
  }
  for (const value of shellEnv.PI_CONFIG_DIR ?? []) {
    add('omp', value, usableOmpConfigDir)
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
  reader?: PluginHookReaderContext
) {
  const pi = collectPiAgentExtensionDirs(home, env, {}, locations.launchSettings, reader)
  return {
    openCodeConfigDirs: collectOpenCodeConfigDirs(home, env, {}, locations, reader),
    piExtensionDirs: pi.map((entry) => entry.dir)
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
  // Enabled owners claim shared directories before requested removals, then inactive aliases.
  const priority = (agent: PluginHookAgent) =>
    locations.agents?.includes(agent) ? 1 : enabled(locations.launchSettings, agent) ? 0 : 2
  const pi = collectPiAgentExtensionDirs(home, env, shellEnv, locations.launchSettings)
  if (locations.agents) {
    pi.sort((a, b) => priority(a.agent) - priority(b.agent))
  }
  const [openCodeConfigDirs, uniquePiDirs] = await Promise.all([
    dedupeByCanonicalPath(collectOpenCodeConfigDirs(home, env, shellEnv, locations), (dir) =>
      join(dir, 'plugins')
    ),
    dedupeByCanonicalPath(pi, (entry) => entry.dir)
  ])
  return { openCodeConfigDirs, piAgentDirs: groupPiAgentExtensionDirs(uniquePiDirs) }
}
