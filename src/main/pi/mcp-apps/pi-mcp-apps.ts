// Pi names MCP tools `mcp__<server>__<tool>` and drops a tool result's `_meta`, so Orca lists the
// session's servers itself to find which tools render an MCP App.

import { createHash } from 'node:crypto'
import {
  mcpAppToolCallableByApp,
  readMcpAppResourceUri,
  readMcpAppToolResult,
  type AgentJournalMcpApp,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { McpAppConfirmationRequired } from '../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { captureMcpAppSnapshot } from '../../native-chat/mcp-apps/mcp-app-snapshot'
import {
  callMcpToolDirect,
  listMcpToolsDirect,
  readMcpResourceDirect,
  type DirectMcpServer
} from '../../native-chat/mcp-apps/mcp-app-direct-client'
import type { BotToolServer } from '../../../shared/bot-tools'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const LISTING_TTL_MS = 30_000
const MAX_CACHED_SESSIONS = 128

/** Pi's own naming: `mcp__<server>__<tool>`, sanitized and hashed past the provider limit. */
export function piMcpToolName(server: string, tool: string): string {
  const name = `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, '_')
  if (name.length <= 64) {
    return name
  }
  const hash = createHash('sha256').update(`${server}\0${tool}`).digest('hex').slice(0, 8)
  return `${name.slice(0, 64 - hash.length - 1)}_${hash}`
}

export function piDirectMcpServers(
  servers: readonly BotToolServer[],
  cwd: string,
  env: Readonly<Record<string, string>> = {}
): DirectMcpServer[] {
  const out: DirectMcpServer[] = []
  for (const server of servers) {
    if ('url' in server) {
      out.push({
        name: server.name,
        transport: 'http',
        url: server.url,
        headers: expandHeaderEnv(server.headers, env)
      })
    } else {
      out.push({
        name: server.name,
        transport: 'stdio',
        command: server.command,
        args: [...server.args],
        env: { ...server.env },
        cwd
      })
    }
  }
  return out
}

/** Pi writes `Bearer ${VAR}` in a relayed server's header and keeps the token in its env. */
function expandHeaderEnv(
  headers: Readonly<Record<string, string>> | undefined,
  env: Readonly<Record<string, string>>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    out[key] = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => env[name] ?? '')
  }
  return out
}

export type PiMcpToolEntry = {
  server: string
  tool: string
  resourceUri: string
  definition: Record<string, unknown>
}

function mcpAppResourceUri(meta: unknown): string | null {
  if (!isPlainRecord(meta)) {
    return null
  }
  const ui = isPlainRecord(meta.ui) ? meta.ui : null
  const fromUi = ui ? readMcpAppResourceUri(ui.resourceUri) : null
  return fromUi ?? readMcpAppResourceUri(meta['ui/resourceUri'])
}

/** One server tool as a Pi app entry, or null when it renders no app. */
export function piAppToolEntry(
  server: string,
  definition: Record<string, unknown>
): PiMcpToolEntry | null {
  const name = typeof definition.name === 'string' ? definition.name : null
  const resourceUri = name ? mcpAppResourceUri(definition._meta) : null
  return name && resourceUri ? { server, tool: name, resourceUri, definition } : null
}

/** The app tools of a session's servers, by Pi's tool name. */
async function listAppTools(servers: DirectMcpServer[]): Promise<Map<string, PiMcpToolEntry>> {
  const entries = new Map<string, PiMcpToolEntry>()
  await Promise.all(
    servers.map(async (server) => {
      for (const definition of await listMcpToolsDirect(server)) {
        const entry = piAppToolEntry(server.name, definition)
        if (entry) {
          entries.set(piMcpToolName(server.name, entry.tool), entry)
        }
      }
    })
  )
  return entries
}

type IndexEntry = { at: number; tools: Promise<Map<string, PiMcpToolEntry>> }
const listings = new Map<string, IndexEntry>()

function cachedAppTools(
  sessionId: string,
  servers: DirectMcpServer[]
): Promise<Map<string, PiMcpToolEntry>> {
  const kept = listings.get(sessionId)
  if (kept && Date.now() - kept.at < LISTING_TTL_MS) {
    return kept.tools
  }
  const tools = listAppTools(servers)
  listings.delete(sessionId)
  listings.set(sessionId, { at: Date.now(), tools })
  // A failed listing must not stick for its window.
  tools.catch(() => listings.get(sessionId)?.tools === tools && listings.delete(sessionId))
  for (const oldest of listings.keys()) {
    if (listings.size <= MAX_CACHED_SESSIONS) {
      break
    }
    listings.delete(oldest)
  }
  return tools
}

/** Forget a chat's tool listing when its agent goes. */
export function forgetPiMcpAppTools(sessionId: string): void {
  listings.delete(sessionId)
}

export function findDirectServer(
  servers: DirectMcpServer[],
  name: string
): DirectMcpServer | undefined {
  return servers.find((server) => server.name === name)
}

/** Pi nests the server's own call result under `structuredContent`, with `_meta` already dropped. */
export function piMcpAppToolResult(value: unknown): McpAppToolResult | null {
  const raw =
    isPlainRecord(value) &&
    isPlainRecord(value.details) &&
    isPlainRecord(value.structuredContent) &&
    'content' in value.structuredContent
      ? value.structuredContent
      : value
  return readMcpAppToolResult(raw)
}

/** Snapshots the app a completed Pi MCP tool call rendered; any failure leaves the plain tool row. */
export async function capturePiMcpApp(
  sessionId: string,
  servers: readonly BotToolServer[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  call: { name: string; input: unknown; result: unknown }
): Promise<AgentJournalMcpApp | null> {
  if (!call.name.startsWith('mcp__')) {
    return null
  }
  const direct = piDirectMcpServers(servers, cwd, env)
  const entry = (await cachedAppTools(sessionId, direct)).get(call.name)
  if (!entry) {
    return null
  }
  const server = findDirectServer(direct, entry.server)
  if (!server) {
    return null
  }
  return captureMcpAppSnapshot(
    {
      server: entry.server,
      tool: entry.tool,
      resourceUri: entry.resourceUri,
      toolDefinition: entry.definition,
      input: call.input,
      result: piMcpAppToolResult(call.result)
    },
    (_server, uri) => readMcpResourceDirect(server, uri)
  )
}

export type PiMcpAppSession = {
  sessionId: string
  servers: readonly BotToolServer[]
  cwd: string
  env: Readonly<Record<string, string>>
}

function requiredServer(
  session: PiMcpAppSession,
  name: string
): DirectMcpServer {
  const server = findDirectServer(piDirectMcpServers(session.servers, session.cwd, session.env), name)
  if (!server) {
    throw new Error(`MCP server not available: ${name}`)
  }
  return server
}

/** An app reaches only its own server, which Orca opens directly for it. */
export function createPiMcpApps(
  live: (sessionId: string) => PiMcpAppSession | null
): StructuredAgentSessionMcpApps {
  const session = (sessionId: string): PiMcpAppSession => {
    const found = live(sessionId)
    if (!found) {
      throw new Error('Pi is not running in this chat. Send a message to start it again.')
    }
    return found
  }
  return {
    callTool: async (sessionId, call) => {
      const server = requiredServer(session(sessionId), call.server)
      const definition = (await listMcpToolsDirect(server)).find((tool) => tool.name === call.tool)
      if (!definition || !mcpAppToolCallableByApp(definition._meta)) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      const annotations = isPlainRecord(definition.annotations) ? definition.annotations : {}
      if (annotations.readOnlyHint !== true && !call.confirmed) {
        throw new McpAppConfirmationRequired(call.tool)
      }
      const result = await callMcpToolDirect(server, call.tool, call.arguments)
      if (!result) {
        throw new Error(`${call.tool} returned no result.`)
      }
      return result
    },
    readResource: async (sessionId, read) =>
      readMcpResourceDirect(requiredServer(session(sessionId), read.server), read.uri)
  }
}
