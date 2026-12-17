// Where each agent keeps its own MCP servers on this host, and how each file spells them.
import { join, resolve } from 'node:path'
import type { AgentMcpConfigDialect } from '../../../shared/mcp/agent-mcp-config-entry'
import { antigravityOrcaHomeFolder } from '../../antigravity/antigravity-agy-orca-home'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { hasCustomCodexHomeOverride } from '../../codex/configuration/homes/codex-real-home-path'

/** The agents whose own MCP config Orca reads, in the order merged rows name them. */
export const MCP_CONFIG_AGENTS = [
  'claude',
  'codex',
  'opencode',
  'gemini',
  'copilot',
  'pi',
  'grok',
  'cursor',
  'droid',
  'amp',
  'antigravity'
] as const
export type McpConfigAgent = (typeof MCP_CONFIG_AGENTS)[number]

export type AgentMcpConfigLocation = {
  agent: McpConfigAgent
  path: string
  format: 'json' | 'toml'
  /** A repo's own file is shared with the team, so Orca never moves servers out of it. */
  scope: 'user' | 'project'
}

export type AgentMcpConfigContext = {
  homeDir: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** `env` is one session's launch environment, not Orca's own. */
  forLaunch?: boolean
}

const envDir = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  env[name]?.trim() || undefined

const resolveLaunchPath = (value: string, projectPath?: string): string =>
  projectPath ? resolve(projectPath, value) : value

/** Codex's own home: a CODEX_HOME the user set, never one Orca launched this process with. */
export function codexSourceHome(context: AgentMcpConfigContext): string {
  return hasCustomCodexHomeOverride(context.env) && context.env.CODEX_HOME
    ? context.env.CODEX_HOME.trim()
    : join(context.homeDir, '.codex')
}

const xdgConfigHome = (context: AgentMcpConfigContext): string =>
  envDir(context.env, 'XDG_CONFIG_HOME') ?? join(context.homeDir, '.config')

/** Claude's global config file for `configDir` (its default when undefined), as Claude picks it. */
export async function claudeGlobalConfigFile(
  context: AgentMcpConfigContext,
  configDir: string | undefined
): Promise<string> {
  return resolveClaudeGlobalConfigFileAsync({
    env: {
      CLAUDE_CONFIG_DIR: configDir,
      CLAUDE_CODE_CUSTOM_OAUTH_URL: readEnvironmentVariable(
        context.env,
        'CLAUDE_CODE_CUSTOM_OAUTH_URL',
        context.platform
      )
    },
    homeDir: context.homeDir,
    style: context.platform === 'win32' ? 'win32' : 'posix'
  })
}

async function userFiles(
  agent: McpConfigAgent,
  context: AgentMcpConfigContext,
  projectPath?: string
): Promise<string[]> {
  const { homeDir, env } = context
  switch (agent) {
    case 'claude':
      // A config dir Orca injected for a managed account is not the user's own.
      return [await claudeGlobalConfigFile(context, readUserClaudeConfigDir(env, context.platform))]
    case 'codex':
      return [join(codexSourceHome(context), 'config.toml')]
    case 'opencode': {
      const custom = envDir(env, 'OPENCODE_CONFIG_DIR')
      const dir = custom
        ? resolveLaunchPath(custom, projectPath)
        : join(xdgConfigHome(context), 'opencode')
      const explicit = envDir(env, 'OPENCODE_CONFIG')
      return [
        join(dir, 'opencode.json'),
        join(dir, 'opencode.jsonc'),
        ...(explicit ? [resolveLaunchPath(explicit, projectPath)] : [])
      ]
    }
    case 'gemini':
      return [join(homeDir, '.gemini', 'settings.json')]
    case 'copilot':
      return [join(envDir(env, 'COPILOT_HOME') ?? join(homeDir, '.copilot'), 'mcp-config.json')]
    case 'pi':
      return [join(envDir(env, 'PI_CODING_AGENT_DIR') ?? join(homeDir, '.pi', 'agent'), 'mcp.json')]
    case 'grok':
      return [join(envDir(env, 'GROK_HOME') ?? join(homeDir, '.grok'), 'config.toml')]
    case 'cursor':
      return [join(envDir(env, 'CURSOR_CONFIG_DIR') ?? join(homeDir, '.cursor'), 'mcp.json')]
    case 'droid':
      return [join(envDir(env, 'FACTORY_HOME_OVERRIDE') ?? homeDir, '.factory', 'mcp.json')]
    case 'amp':
      return [join(xdgConfigHome(context), 'amp', 'settings.json')]
    case 'antigravity': {
      // Only an Orca-owned chat home (`--gemini-dir`) relocates the file; agy ignores GEMINI_HOME.
      const geminiHome = context.forLaunch ? envDir(env, 'GEMINI_HOME') : undefined
      const chatHome =
        geminiHome && antigravityOrcaHomeFolder({ variable: 'GEMINI_HOME', path: geminiHome })
          ? geminiHome
          : undefined
      return [join(chatHome ?? join(homeDir, '.gemini'), 'config', 'mcp_config.json')]
    }
  }
}

function projectFiles(agent: McpConfigAgent, projectPath: string): string[] {
  switch (agent) {
    case 'claude':
      return [join(projectPath, '.mcp.json')]
    case 'codex':
      return [join(projectPath, '.codex', 'config.toml')]
    case 'opencode':
      return [
        join(projectPath, 'opencode.json'),
        join(projectPath, 'opencode.jsonc'),
        join(projectPath, '.opencode', 'opencode.json'),
        join(projectPath, '.opencode', 'opencode.jsonc')
      ]
    case 'gemini':
      return [join(projectPath, '.gemini', 'settings.json')]
    case 'pi':
      return [join(projectPath, '.pi', 'mcp.json')]
    case 'grok':
      return [join(projectPath, '.grok', 'config.toml')]
    case 'cursor':
      return [join(projectPath, '.cursor', 'mcp.json')]
    case 'droid':
      return [join(projectPath, '.factory', 'mcp.json')]
    case 'copilot':
    case 'amp':
    case 'antigravity':
      return []
  }
}

const formatOf = (agent: McpConfigAgent): AgentMcpConfigLocation['format'] =>
  agent === 'codex' || agent === 'grok' ? 'toml' : 'json'

/** The agent's files in `projectPath`'s repo only. */
export function agentMcpProjectConfigLocations(
  agent: McpConfigAgent,
  projectPath: string
): AgentMcpConfigLocation[] {
  const format = formatOf(agent)
  return projectFiles(agent, projectPath).map((path) => ({
    agent,
    path,
    format,
    scope: 'project' as const
  }))
}

/** How one launch reads the agent's files, where its release decides. */
export type AgentMcpLaunchRead = { openCodeRelease: 1 | 2 }

/**
 * The agent's user files, plus its files in `projectPath`'s repo when one is given. OpenCode 2 reads
 * `OPENCODE_CONFIG_DIR` instead of its global folder; a `launch` of OpenCode 1 reads both, in order.
 */
export async function agentMcpConfigLocations(
  agent: McpConfigAgent,
  context: AgentMcpConfigContext,
  projectPath?: string,
  launch?: AgentMcpLaunchRead
): Promise<AgentMcpConfigLocation[]> {
  if (agent === 'opencode' && launch?.openCodeRelease === 1) {
    return openCode1Locations(context, projectPath)
  }
  const format = formatOf(agent)
  return [
    ...(await userFiles(agent, context, launch ? projectPath : undefined)).map((path) => ({
      agent,
      path,
      format,
      scope: 'user' as const
    })),
    ...(projectPath ? agentMcpProjectConfigLocations(agent, projectPath) : [])
  ]
}

/**
 * OpenCode 1's merge order (lowest to highest precedence): the global XDG folder (`config.json`,
 * `opencode.json`, `opencode.jsonc`), `OPENCODE_CONFIG`, project files, `~/.opencode`, then
 * `OPENCODE_CONFIG_DIR`. Deduplicated keeping the last occurrence so higher precedence wins.
 */
function openCode1Locations(
  context: AgentMcpConfigContext,
  projectPath?: string
): AgentMcpConfigLocation[] {
  const global = join(xdgConfigHome(context), 'opencode')
  const explicit = envDir(context.env, 'OPENCODE_CONFIG')
  const custom = envDir(context.env, 'OPENCODE_CONFIG_DIR')
  // OpenCode 1.18+ loads opencode.json before opencode.jsonc everywhere (so .jsonc wins);
  // global loads config.json first.
  const files = (dir: string): string[] => [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc')]
  const at =
    (scope: AgentMcpConfigLocation['scope']) =>
    (paths: string[]): AgentMcpConfigLocation[] =>
      paths.map((path) => ({ agent: 'opencode', path, format: 'json', scope }))
  const raw: AgentMcpConfigLocation[] = [
    ...at('user')([join(global, 'config.json'), ...files(global)]),
    ...at('user')(explicit ? [resolveLaunchPath(explicit, projectPath)] : []),
    ...at('project')(
      projectPath ? [projectPath, join(projectPath, '.opencode')].flatMap(files) : []
    ),
    ...at('user')(
      [
        join(context.homeDir, '.opencode'),
        ...(custom ? [resolveLaunchPath(custom, projectPath)] : [])
      ].flatMap(files)
    )
  ]
  const seen = new Set<string>()
  const deduped: AgentMcpConfigLocation[] = []
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const location = raw[i]!
    const key = context.platform === 'win32' ? location.path.toLowerCase() : location.path
    if (!seen.has(key)) {
      seen.add(key)
      deduped.push(location)
    }
  }
  return deduped.toReversed()
}

/** Config the agent reads from `env` after every file: OpenCode's `OPENCODE_CONFIG_CONTENT`. */
export function agentMcpInlineConfig(
  agent: McpConfigAgent,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): { location: AgentMcpConfigLocation; text: string }[] {
  const text =
    agent === 'opencode'
      ? readEnvironmentVariable(env, 'OPENCODE_CONFIG_CONTENT', platform)?.trim()
      : undefined
  const location = {
    agent,
    path: 'OPENCODE_CONFIG_CONTENT',
    format: 'json',
    scope: 'user'
  } as const
  return text ? [{ location, text }] : []
}

export type AgentMcpServerBlock = {
  /** The key path of the object holding the servers, by name. */
  path: string[]
  dialect: AgentMcpConfigDialect
  /** Claude's per-project (local scope) servers in its user file. */
  projectPath?: string
  /** Names the agent keeps switched off here (Claude's `/mcp disable` list, Grok's file-wide one). */
  disabledNames?: ReadonlySet<string>
  /** Names with tool limits kept outside the entry (Grok's `disabled_mcp_tools`): never imported. */
  restrictedNames?: ReadonlySet<string>
}

const nameSet = (value: unknown): Set<string> =>
  new Set(Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [])

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** Where in a parsed file the servers sit; Claude's user file holds one block per project too. */
export function agentMcpServerBlocks(
  location: AgentMcpConfigLocation,
  parsed: Record<string, unknown>,
  skipProject: (projectPath: string) => boolean
): AgentMcpServerBlock[] {
  switch (location.agent) {
    case 'claude': {
      const user: AgentMcpServerBlock = { path: ['mcpServers'], dialect: 'mcp-json' }
      if (location.scope === 'project') {
        return [user]
      }
      const projects = record(parsed.projects) ?? {}
      const blocks = Object.keys(projects)
        .filter((projectPath) => !skipProject(projectPath))
        .map((projectPath) => {
          const project = record(projects[projectPath])
          return {
            path: ['projects', projectPath, 'mcpServers'],
            dialect: 'mcp-json' as const,
            projectPath,
            disabledNames: nameSet(project?.disabledMcpServers)
          }
        })
      return [user, ...blocks]
    }
    case 'codex':
      return [{ path: ['mcp_servers'], dialect: 'codex-toml' }]
    case 'grok':
      return [
        {
          path: ['mcp_servers'],
          dialect: 'grok-toml',
          disabledNames: nameSet(parsed.disabled_mcp_servers),
          restrictedNames: new Set(Object.keys(record(parsed.disabled_mcp_tools) ?? {}))
        }
      ]
    case 'gemini':
      return [{ path: ['mcpServers'], dialect: 'gemini' }]
    case 'opencode': {
      // 2.x nests servers under `mcp.servers`; 1.x keys them straight under `mcp`, where a 1.x
      // server named "servers" still carries its own `type`.
      const servers = record(record(parsed.mcp)?.servers)
      return servers && typeof servers.type !== 'string'
        ? [{ path: ['mcp', 'servers'], dialect: 'opencode-v2' }]
        : [{ path: ['mcp'], dialect: 'opencode-v1' }]
    }
    case 'amp':
      return [{ path: ['amp.mcpServers'], dialect: 'mcp-json' }]
    case 'pi':
      return [{ path: ['mcpServers'], dialect: 'pi-json' }]
    case 'copilot':
    case 'cursor':
    case 'droid':
    case 'antigravity':
      return [{ path: ['mcpServers'], dialect: 'mcp-json' }]
  }
}
