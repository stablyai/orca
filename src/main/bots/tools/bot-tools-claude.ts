// A Claude Code bot's own tools reach its chats as extra MCP config at launch (never written to the
// owner's config: `claude mcp add --scope local` saves under a git repo's root, so a home kept in git
// would hand them to every session). Sign-ins need a configured server, so each bot has a sign-in
// folder of its own, made a git repo so Claude keys it to itself, mirroring the bot's servers; Claude
// keeps a token by server name and URL, so the chats' launch config finds it.
import type { McpHttpServerConfig, McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BotInheritedTool, BotToolServer } from '#shared/bot-tools'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { rawOrcaBridgeEntry } from '#shared/mcp/agent-mcp-bridge-entry'
import { toClaudeTrustKey } from '../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { reportedClaudeAiConnectors } from '../../claude/structured/lifecycle/claude-ai-connector-reports'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { cmdShimmedCommand } from '../../windows/windows-cmd-shim-command'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'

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

/** The connectors this account once loaded; none when its login or settings may keep them out. */
function savedClaudeAiConnectors(
  config: Record<string, unknown>,
  settings: readonly Record<string, unknown>[],
  env: Readonly<Record<string, string>>
): ReadonlySet<string> {
  const mayBeOff =
    [env, ...settings.map((file) => record(file.env))].some(
      (vars) =>
        CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => isNonSubscriptionEnvInUse(name, vars[name])) ||
        /^(0|false|no|off)$/i.test(String(vars.ENABLE_CLAUDEAI_MCP_SERVERS ?? '').trim())
    ) ||
    settings.some(
      (file) =>
        file.disableClaudeAiConnectors === true || file.allowedMcpServers || file.apiKeyHelper
    )
  return mayBeOff ? new Set() : nameSet(config.claudeAiMcpEverConnected)
}

/** The owner's enabled servers/plugins/connectors, plus every server name Claude reserves in `folder`. */
export async function readClaudeOwnerTools(
  configDir: string | null,
  folder: string,
  env: Readonly<Record<string, string>>
): Promise<{ inherited: BotInheritedTool[]; taken: ReadonlySet<string> }> {
  const [config, settings, ...folderSettings] = await Promise.all([
    claudeAccountConfigFile(configDir).then(readJson),
    readJson(join(configDir ?? join(homedir(), '.claude'), 'settings.json')),
    readJson(join(folder, '.claude', 'settings.json')),
    readJson(join(folder, '.claude', 'settings.local.json'))
  ])
  // Claude only switches servers off via projects[<cwd>].disabledMcpServers (not per-entry flags),
  // and that list disables by name — including dynamic launch-supplied servers of the same name.
  const disabledNames = new Set<string>()
  const projectBlocks = claudeProjectEntries(config, folder)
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
  const loaded =
    reportedClaudeAiConnectors(configDir, folder) ??
    savedClaudeAiConnectors(config, [settings, ...folderSettings], env)
  const connectors = [...loaded].flatMap((name) =>
    disabledNames.has(name) || effective.has(name) ? [] : [{ name }]
  )
  const taken = new Set<string>([...effective.keys(), ...disabledNames])
  const plugins = Object.entries(record(settings.enabledPlugins)).flatMap(([key, on]) =>
    on === true ? [{ name: key.split('@')[0] ?? key, plugin: true as const }] : []
  )
  return { inherited: [...servers, ...connectors, ...plugins], taken }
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

// A command tool never signs in, so Claude's file gets its program alone: keys sit in env and args.
const mirroredServer = (server: BotToolServer): BotToolServer =>
  'url' in server ? server : { name: server.name, command: server.command, args: [] }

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
  const same = await Promise.all(
    servers.map(async (server) => {
      const saved = mirror[server.name]
      // An older Orca's full copy stays as it is.
      return (await sameConfig(saved, mirroredServer(server))) || (await sameConfig(saved, server))
    })
  )
  return servers.filter((_, index) => !same[index])
}

// JSON, so no flag can swallow the name or an argument.
export const claudeMirrorArgs = async (server: BotToolServer): Promise<string[]> => [
  'mcp',
  'add-json',
  '--scope',
  'local',
  server.name,
  JSON.stringify(await claudeServerConfig(mirroredServer(server)))
]

export const claudeUnmirrorArgs = (name: string): string[] => [
  'mcp',
  'remove',
  '--scope',
  'local',
  name
]
