// Where each agent keeps its own MCP servers on this host, and how each file spells them.
import { join, win32 } from 'node:path'
import { resolveGajaeCodeHomeForEnv } from '../../gajae-code/gajae-code-configured-model'
import type { AgentMcpConfigDialect } from '../../../shared/mcp/agent-mcp-config-entry'
import { antigravityOrcaHomeFolder } from '../../antigravity/orca-home/antigravity-agy-orca-home'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { hasCustomCodexHomeOverride } from '../../codex/configuration/homes/codex-real-home-path'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import {
  openCodeLaunchConfigLocations,
  openCodeDiscoveryConfigLocations
} from './opencode-mcp-config-locations'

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
  'antigravity',
  'muse',
  'zcode',
  // GJC's native scopes: user `~/.gjc/agent/mcp.json`, project `.gjc/mcp.json`.
  'gajae-code'
] as const
export type McpConfigAgent = (typeof MCP_CONFIG_AGENTS)[number]

export type AgentMcpConfigLocation = {
  agent: McpConfigAgent
  path: string
  format: 'json' | 'toml'
  /** A repo's own file is shared with the team, so Orca never moves servers out of it. */
  scope: 'user' | 'project'
  /** In-memory config text read from env (e.g. `OPENCODE_CONFIG_CONTENT`) instead of disk. */
  inlineText?: string
}

export type AgentMcpConfigContext = {
  homeDir: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** `env` is one session's launch environment, not Orca's own. */
  forLaunch?: boolean
}

const envDir = (context: AgentMcpConfigContext, name: string): string | undefined =>
  readEnvironmentVariable(context.env, name, context.platform)?.trim() || undefined

/** Codex's own home: a CODEX_HOME the user set, never one Orca launched this process with. */
export function codexSourceHome(context: AgentMcpConfigContext): string {
  const codexHome = readEnvironmentVariable(context.env, 'CODEX_HOME', context.platform)?.trim()
  return codexHome && hasCustomCodexHomeOverride(context.env, context.platform)
    ? codexHome
    : join(context.homeDir, '.codex')
}

const xdgConfigHome = (context: AgentMcpConfigContext): string =>
  envDir(context, 'XDG_CONFIG_HOME') ?? join(context.homeDir, '.config')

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
  agent: Exclude<McpConfigAgent, 'opencode'>,
  context: AgentMcpConfigContext
): Promise<string[]> {
  const { homeDir, env } = context
  switch (agent) {
    case 'claude':
      // A config dir Orca injected for a managed account is not the user's own.
      return [await claudeGlobalConfigFile(context, readUserClaudeConfigDir(env, context.platform))]
    case 'codex':
      return [join(codexSourceHome(context), 'config.toml')]
    case 'gemini':
      return [join(homeDir, '.gemini', 'settings.json')]
    case 'copilot':
      return [join(envDir(context, 'COPILOT_HOME') ?? join(homeDir, '.copilot'), 'mcp-config.json')]
    case 'pi':
      return [
        join(
          expandLeadingHomePath(
            envDir(context, 'PI_CODING_AGENT_DIR') ?? join(homeDir, '.pi', 'agent'),
            homeDir
          ),
          'mcp.json'
        )
      ]
    case 'grok':
      return [join(envDir(context, 'GROK_HOME') ?? join(homeDir, '.grok'), 'config.toml')]
    case 'cursor':
      return [join(envDir(context, 'CURSOR_CONFIG_DIR') ?? join(homeDir, '.cursor'), 'mcp.json')]
    case 'droid':
      return [join(envDir(context, 'FACTORY_HOME_OVERRIDE') ?? homeDir, '.factory', 'mcp.json')]
    case 'amp':
      return [join(xdgConfigHome(context), 'amp', 'settings.json')]
    case 'muse':
      return [join(xdgConfigHome(context), 'muse', 'settings.json')]
    case 'antigravity': {
      // Only an Orca-owned chat home (`--gemini-dir`) relocates the file; agy ignores GEMINI_HOME.
      const geminiHome = context.forLaunch ? env.GEMINI_HOME?.trim() : undefined
      const chatHome =
        geminiHome && antigravityOrcaHomeFolder({ variable: 'GEMINI_HOME', path: geminiHome })
          ? geminiHome
          : undefined
      return [join(chatHome ?? join(homeDir, '.gemini'), 'config', 'mcp_config.json')]
    }
    case 'zcode': {
      const cliDir = join(
        expandLeadingHomePath(
          envDir(context, 'ZCODE_STORAGE_DIR') ?? join(homeDir, '.zcode'),
          homeDir
        ),
        'cli'
      )
      const explicitSettings = envDir(context, 'ZCODE_CLI_SETTINGS_FILE')
      return [
        ...(explicitSettings ? [expandLeadingHomePath(explicitSettings, homeDir)] : []),
        join(cliDir, 'setting.json'),
        join(cliDir, 'config.json')
      ]
    }
    case 'gajae-code': {
      const pathJoin = context.platform === 'win32' ? win32.join : join
      const gjcEnv = {
        GJC_CODING_AGENT_DIR: readEnvironmentVariable(
          env,
          'GJC_CODING_AGENT_DIR',
          context.platform
        ),
        GJC_CONFIG_DIR: readEnvironmentVariable(env, 'GJC_CONFIG_DIR', context.platform)
      }
      return [pathJoin(resolveGajaeCodeHomeForEnv(gjcEnv, homeDir, context.platform), 'mcp.json')]
    }
  }
}

function projectFiles(agent: McpConfigAgent, projectPath: string): string[] {
  switch (agent) {
    case 'claude':
    case 'muse':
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
    case 'zcode':
      return []
    case 'gajae-code':
      return [join(projectPath, '.gjc', 'mcp.json')]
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
  if (agent === 'opencode' && launch) {
    return openCodeLaunchConfigLocations(context, launch, projectPath)
  }
  const project = projectPath ? agentMcpProjectConfigLocations(agent, projectPath) : []
  if (agent === 'opencode') {
    return openCodeDiscoveryConfigLocations(context, projectPath, project)
  }
  const format = formatOf(agent)
  return [
    ...(await userFiles(agent, context)).map((path) => ({
      agent,
      path,
      format,
      scope: 'user' as const
    })),
    ...project
  ]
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
    case 'zcode':
      return [{ path: ['mcp', 'servers'], dialect: 'mcp-json' }]
    case 'pi':
      return [{ path: ['mcpServers'], dialect: 'pi-json' }]
    case 'copilot':
    case 'cursor':
    case 'droid':
    case 'antigravity':
    case 'muse':
    case 'gajae-code':
      return [{ path: ['mcpServers'], dialect: 'mcp-json' }]
  }
}
