// An ACP agent (OpenCode) reports the MCP App it ran in its tool result; Orca reads the app's
// document from the server itself, since ACP carries no resource read.

import {
  mcpAppToolCallableByApp,
  type AgentJournalMcpApp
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
import type { McpServer } from '../generated/acp-protocol.generated'
import type { AcpMcpAppMetadata } from '../timeline/acp-mcp-app-metadata'
import { isPlainRecord } from '../../../shared/validation/plain-record'

function envPairs(value: unknown): Record<string, string> {
  const env: Record<string, string> = {}
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isPlainRecord(entry) && typeof entry.name === 'string' && typeof entry.value === 'string') {
        env[entry.name] = entry.value
      }
    }
  } else if (isPlainRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'string') {
        env[key] = entry
      }
    }
  }
  return env
}

/** An ACP-launched server Orca can reach directly; an agent-hosted (`acp`) server it cannot. */
export function toDirectServer(server: McpServer, cwd: string): DirectMcpServer | null {
  if (!isPlainRecord(server) || typeof server.name !== 'string') {
    return null
  }
  const name = server.name
  if (typeof server.url === 'string') {
    return { name, transport: 'http', url: server.url, headers: envPairs(server.headers) }
  }
  if (typeof server.command === 'string' && Array.isArray(server.args)) {
    return {
      name,
      transport: 'stdio',
      command: server.command,
      args: server.args.filter((arg): arg is string => typeof arg === 'string'),
      env: envPairs(server.env),
      cwd
    }
  }
  return null
}

export function acpDirectMcpServers(session: {
  mcpServers?: readonly McpServer[]
  cwd: string
}): DirectMcpServer[] {
  const out: DirectMcpServer[] = []
  for (const server of session.mcpServers ?? []) {
    const mapped = toDirectServer(server, session.cwd)
    if (mapped) {
      out.push(mapped)
    }
  }
  return out
}

/** OpenCode names a tool `<server>_<tool>`, both parts sanitized, so a call's name is not the server's. */
const openCodeToolNamePart = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_')

export function acpServerToolDefinition(
  definitions: readonly Record<string, unknown>[],
  appTool: string
): Record<string, unknown> | undefined {
  return definitions.find(
    (definition) =>
      typeof definition.name === 'string' &&
      (definition.name === appTool || openCodeToolNamePart(definition.name) === appTool)
  )
}

/** Snapshots the app an ACP tool call rendered; any failure leaves the plain tool row. */
export async function captureAcpMcpApp(
  session: { mcpServers?: readonly McpServer[]; cwd: string },
  app: AcpMcpAppMetadata
): Promise<AgentJournalMcpApp | null> {
  const server = acpDirectMcpServers(session).find((candidate) => candidate.name === app.server)
  if (!server) {
    return null
  }
  const definition = acpServerToolDefinition(await listMcpToolsDirect(server), app.tool)
  return captureMcpAppSnapshot(
    {
      server: app.server,
      tool: typeof definition?.name === 'string' ? definition.name : app.tool,
      resourceUri: app.resourceUri,
      ...(definition ? { toolDefinition: definition } : {}),
      input: app.input,
      result: app.result
    },
    (_server, uri) => readMcpResourceDirect(server, uri)
  )
}

export type AcpMcpAppHost = {
  ended: boolean
  connection: { closed: boolean }
  mcpServers?: readonly McpServer[]
  cwd: string
}

function liveSession(
  sessions: ReadonlyMap<string, AcpMcpAppHost>,
  sessionId: string
): AcpMcpAppHost {
  const session = sessions.get(sessionId)
  if (!session || session.ended || session.connection.closed) {
    throw new Error('The agent is not running in this chat. Send a message to start it again.')
  }
  return session
}

function findServer(session: AcpMcpAppHost, name: string): DirectMcpServer {
  const server = acpDirectMcpServers(session).find((candidate) => candidate.name === name)
  if (!server) {
    throw new Error(`MCP server not available: ${name}`)
  }
  return server
}

/** An app reaches only its own server, which Orca opens directly for it. */
export function createAcpMcpApps(
  sessions: ReadonlyMap<string, AcpMcpAppHost>
): StructuredAgentSessionMcpApps {
  return {
    callTool: async (sessionId, call) => {
      const session = liveSession(sessions, sessionId)
      const server = findServer(session, call.server)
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
      readMcpResourceDirect(findServer(liveSession(sessions, sessionId), read.server), read.uri)
  }
}
