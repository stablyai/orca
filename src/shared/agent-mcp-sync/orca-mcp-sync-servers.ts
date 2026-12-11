// Orca's own MCP server list (and the workspace project's MCP overrides) as servers the Orca Cloud MCP
// sync can send. Config only: a server whose headers, env or sign-in hold a secret is listed but left
// out, so no secret value or token ever leaves this computer this way.
import type { BotToolServer } from '../bot-tools'
import { isMcpServerOnInWorkspace, type McpServer } from '../mcp-servers/mcp-servers'
import type { ProjectMcpServerEntry } from '../project/project-config-types'
import type { McpSyncAgent } from './mcp-sync-contract'
import type { LocalMcpServer } from './mcp-sync-plan'

const SYNC_AGENTS: readonly McpSyncAgent[] = ['claude', 'codex']

type OrcaMcpServerInput = {
  /** Orca's list as clients see it, and each server's stored entry by id. */
  views: readonly McpServer[]
  storedById: ReadonlyMap<string, BotToolServer>
  /** The workspace's key in a server's Workspaces (its repo id), or null when unknown. */
  workspaceKey: string | null
  /** The workspace project's sparse overrides by server name. */
  projectMcp?: Readonly<Record<string, ProjectMcpServerEntry>>
}

type Portable = { config: Record<string, unknown> } | { skip: 'needs-secret' | 'needs-sign-in' }

function hasKeys(value: Readonly<Record<string, unknown>> | undefined): boolean {
  return value !== undefined && Object.keys(value).length > 0
}

/** A URL with a user or password in it carries a secret; one that doesn't parse is never copied either. */
function urlCarriesSecret(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.username !== '' || parsed.password !== ''
  } catch {
    return true
  }
}

function portableOf(stored: BotToolServer, signsIn: boolean): Portable {
  if ('url' in stored) {
    if (hasKeys(stored.headers) || stored.credential || urlCarriesSecret(stored.url)) {
      return { skip: 'needs-secret' }
    }
    return signsIn ? { skip: 'needs-sign-in' } : { config: { url: stored.url } }
  }
  return hasKeys(stored.env)
    ? { skip: 'needs-secret' }
    : { config: { command: stored.command, args: [...stored.args] } }
}

function overrideOf(entry: ProjectMcpServerEntry | undefined): {
  on: boolean | null
  config: Record<string, unknown> | null
  needsSecret: boolean
} {
  if (entry === undefined) {
    return { on: null, config: null, needsSecret: false }
  }
  if (typeof entry === 'boolean') {
    return { on: entry, config: null, needsSecret: false }
  }
  const config = entry.url
    ? { url: entry.url }
    : entry.command
      ? { command: entry.command, args: [...(entry.args ?? [])] }
      : null
  return {
    on: entry.enabled ?? null,
    config,
    needsSecret:
      (entry.envVarNames?.length ?? 0) > 0 || (entry.url ? urlCarriesSecret(entry.url) : false)
  }
}

/** One row per agent: Claude takes `type: 'http'` for a URL server, Codex the bare table. */
function perAgent(
  name: string,
  portable: Portable,
  agentsOff: readonly string[]
): LocalMcpServer[] {
  return SYNC_AGENTS.filter((agent) => !agentsOff.includes(agent)).map((agent) => ({
    agent,
    name,
    source: 'orca',
    config:
      'config' in portable && agent === 'claude' && 'url' in portable.config
        ? { type: 'http', ...portable.config }
        : 'config' in portable
          ? portable.config
          : {},
    ...('skip' in portable ? { skip: portable.skip } : {})
  }))
}

export function orcaMcpServersForSync(input: OrcaMcpServerInput): LocalMcpServer[] {
  const servers: LocalMcpServer[] = []
  const listed = new Set<string>()
  for (const view of input.views) {
    listed.add(view.name)
    const override = overrideOf(input.projectMcp?.[view.name])
    const on = override.on ?? isMcpServerOnInWorkspace(view.workspaces, input.workspaceKey)
    const stored = input.storedById.get(view.id)
    if (!on || !stored) {
      continue
    }
    const base = portableOf(stored, view.signIn !== undefined)
    // A project's URL or command replaces the server's; a secret the server needs still keeps it out.
    const portable: Portable = override.needsSecret
      ? { skip: 'needs-secret' }
      : override.config && !('skip' in base)
        ? { config: override.config }
        : base
    servers.push(...perAgent(view.name, portable, view.agentsOff))
  }
  // A server only the project names (with a URL or command of its own).
  for (const [name, entry] of Object.entries(input.projectMcp ?? {})) {
    const override = overrideOf(entry)
    if (listed.has(name) || override.on === false || !override.config) {
      continue
    }
    const portable: Portable = override.needsSecret
      ? { skip: 'needs-secret' }
      : { config: override.config }
    servers.push(...perAgent(name, portable, []))
  }
  return servers
}
