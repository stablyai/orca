// A Claude Code bot's own tools reach its chats as extra MCP config at launch (never written to the
// owner's config: `claude mcp add --scope local` saves under a git repo's root, so a home kept in git
// would hand them to every session). Sign-ins need a configured server, so each bot has a sign-in
// folder of its own, made a git repo so Claude keys it to itself, mirroring the bot's servers; Claude
// keeps a token by server name and URL, so the chats' launch config finds it.
import type { McpHttpServerConfig, McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BotInheritedTool, BotToolServer } from '#shared/bot-tools'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { rawOrcaBridgeEntry } from '#shared/mcp/agent-mcp-bridge-entry'
import {
  toClaudeTrustKey,
  updateClaudeGlobalConfig
} from '../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { cmdShimmedCommand } from '../../windows/windows-cmd-shim-command'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import type { BotToolsCli } from './bot-tools-home'

const style = process.platform === 'win32' ? 'win32' : 'posix'

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    return record(JSON.parse(withoutByteOrderMark(await readFile(path, 'utf8'))))
  } catch {
    return {}
  }
}

/** Claude's global config file for the account whose config dir is `configDir` (null: the default). */
function claudeAccountConfigFile(configDir: string | null): Promise<string> {
  return resolveClaudeGlobalConfigFileAsync({
    env: configDir ? { CLAUDE_CONFIG_DIR: configDir } : {},
    homeDir: homedir(),
    style
  })
}

const nameSet = (value: unknown): Set<string> =>
  new Set(Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [])

const comparePathKey = (value: string): string =>
  normalizeRuntimePathForComparison(isWindowsAbsolutePathLike(value) ? value : resolve(value))

function claudeProjectEntries(
  config: Record<string, unknown>,
  folder: string
): Record<string, unknown>[] {
  const projects = config.projects
  if (typeof projects !== 'object' || projects === null || Array.isArray(projects)) {
    return []
  }
  const trustKey = toClaudeTrustKey(folder, style)
  const normalizedFolder = comparePathKey(folder)
  const matches: Record<string, unknown>[] = []
  for (const [key, value] of Object.entries(projects)) {
    if (key === trustKey || comparePathKey(key) === normalizedFolder) {
      matches.push(record(value))
    }
  }
  return matches
}

/** The owner's enabled servers/plugins, plus every server name Claude reserves in `folder`. */
export async function readClaudeOwnerTools(
  configDir: string | null,
  folder?: string
): Promise<{ inherited: BotInheritedTool[]; taken: ReadonlySet<string> }> {
  const [config, settings] = await Promise.all([
    claudeAccountConfigFile(configDir).then(readJson),
    readJson(join(configDir ?? join(homedir(), '.claude'), 'settings.json'))
  ])
  // Claude only switches servers off via projects[<cwd>].disabledMcpServers (not per-entry flags),
  // and that list disables by name — including dynamic launch-supplied servers of the same name.
  const disabledNames = new Set<string>()
  const projectBlocks = folder ? claudeProjectEntries(config, folder) : []
  for (const project of projectBlocks) {
    for (const name of nameSet(project.disabledMcpServers)) {
      disabledNames.add(name)
    }
  }
  const effective = new Map<string, { disabled: boolean; orcaOwned: boolean }>()
  const serverBlocks = [
    record(config.mcpServers),
    ...projectBlocks.map((project) => record(project.mcpServers))
  ]
  for (const block of serverBlocks) {
    for (const [name, raw] of Object.entries(block)) {
      effective.set(name, {
        disabled: disabledNames.has(name),
        orcaOwned: rawOrcaBridgeEntry(raw, 'mcp-json') !== null
      })
    }
  }
  const servers = [...effective].flatMap(([name, state]) =>
    state.disabled || state.orcaOwned ? [] : [{ name }]
  )
  const taken = new Set<string>([...effective.keys(), ...disabledNames])
  const plugins = Object.entries(record(settings.enabledPlugins)).flatMap(([key, on]) =>
    on === true ? [{ name: key.split('@')[0] ?? key, plugin: true as const }] : []
  )
  return { inherited: [...servers, ...plugins], taken }
}

/**
 * The names of the servers Claude already loads in `cwd` for the account in `configDir`: its user
 * servers, its local ones for that folder and the folder's `.mcp.json`. A server from Orca of the
 * same name would shadow or be shadowed by one of them.
 */
export async function claudeOwnServerNames(
  configDir: string | null,
  cwd: string
): Promise<string[]> {
  // The account file holds both the user servers and the folder's local ones: one read serves both.
  const [config, project] = await Promise.all([
    claudeAccountConfigFile(configDir).then(readJson),
    readJson(join(cwd, '.mcp.json'))
  ])
  return [
    ...Object.keys(record(config.mcpServers)),
    ...Object.keys(claudeMirrorIn(config, cwd)),
    ...Object.keys(record(project.mcpServers))
  ]
}

/** A server as Claude's own config writes it. */
async function claudeServerConfig(
  server: BotToolServer,
  platform?: NodeJS.Platform
): Promise<McpHttpServerConfig | McpStdioServerConfig> {
  if ('url' in server) {
    return { type: 'http', url: server.url, ...(server.headers ? { headers: server.headers } : {}) }
  }
  return {
    type: 'stdio',
    ...(await cmdShimmedCommand(server, platform)),
    ...(server.env ? { env: server.env } : {})
  }
}

/** A launch's servers by name, added to the owner's own (never strict). */
export async function claudeServerConfigs(
  servers: readonly BotToolServer[],
  platform?: NodeJS.Platform
): Promise<Record<string, McpHttpServerConfig | McpStdioServerConfig>> {
  return Object.fromEntries(
    await Promise.all(
      servers.map(async (server) => [server.name, await claudeServerConfig(server, platform)])
    )
  )
}

/** The sign-in folder's mirror of each server, by name, as Claude saved it. */
export async function readClaudeMirror(
  configDir: string | null,
  folder: string
): Promise<Record<string, unknown>> {
  return claudeMirrorIn(await readJson(await claudeAccountConfigFile(configDir)), folder)
}

function claudeMirrorIn(config: Record<string, unknown>, folder: string): Record<string, unknown> {
  return record(record(record(config.projects)[toClaudeTrustKey(folder, style)]).mcpServers)
}

const sameConfig = async (saved: unknown, server: BotToolServer): Promise<boolean> => {
  const entry = record(saved)
  const wanted = await claudeServerConfig(server)
  const wantedRecord = record(wanted)
  return ['type', 'url', 'headers', 'command', 'args', 'env'].every(
    (key) =>
      JSON.stringify(entry[key] ?? (key === 'type' ? 'stdio' : undefined)) ===
      JSON.stringify(wantedRecord[key])
  )
}

/** Servers the sign-in folder doesn't mirror yet, or mirrors with another config. */
export async function claudeMirrorChanges(
  mirror: Record<string, unknown>,
  servers: readonly BotToolServer[]
): Promise<BotToolServer[]> {
  const same = await Promise.all(servers.map((server) => sameConfig(mirror[server.name], server)))
  return servers.filter((_, index) => !same[index])
}

// JSON, so no flag can swallow the name or an argument.
export const claudeMirrorArgs = async (server: BotToolServer): Promise<string[]> => [
  'mcp',
  'add-json',
  '--scope',
  'local',
  server.name,
  JSON.stringify(await claudeServerConfig(server))
]

/**
 * Takes servers out of the sign-in folder's mirror; throws when Claude's config can't be written.
 * Not `claude mcp remove`: it also deletes the sign-in, which the owner's own same server shares.
 */
export async function dropClaudeMirrorServers(
  cli: BotToolsCli,
  drop: (name: string, entry: unknown) => boolean
): Promise<void> {
  const configFile = await resolveClaudeGlobalConfigFileAsync({
    env: { ...cli.env, ...(cli.accountHome ? { CLAUDE_CONFIG_DIR: cli.accountHome } : {}) },
    homeDir: homedir(),
    style
  })
  // Claude names the folder by its real path.
  const real = await realpath(cli.signInFolder).catch(() => cli.signInFolder)
  const folders = new Set([comparePathKey(cli.signInFolder), comparePathKey(real)])
  const edit = (config: Record<string, unknown>) => {
    const projects = record(config.projects)
    let changed = false
    for (const [key, value] of Object.entries(projects)) {
      if (!folders.has(comparePathKey(key))) {
        continue
      }
      const project = record(value)
      const servers = Object.entries(record(project.mcpServers))
      const kept = servers.filter(([name, entry]) => !drop(name, entry))
      if (kept.length < servers.length) {
        projects[key] = { ...project, mcpServers: Object.fromEntries(kept) }
        changed = true
      }
    }
    return changed
      ? { kind: 'changed' as const, config: { ...config, projects } }
      : { kind: 'unchanged' as const }
  }
  await updateClaudeGlobalConfig(configFile, edit, { asClaude: true })
}
