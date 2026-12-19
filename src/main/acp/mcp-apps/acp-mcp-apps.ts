// Live MCP Apps tool/resource RPC for ACP sessions, enforcing confirmation on non-read-only tools.
import { readMcpAppToolResult } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import type { RelayMcpToolEntry } from '../../bots/tool-relay/bot-tool-relay-mcp-apps'
import { McpAppConfirmationRequired } from '../../native-chat/mcp-apps/mcp-app-confirmation'
import type { StructuredAgentSessionMcpApps } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import { ACP_MCP_APP_RPC_TIMEOUT_MS, type AcpMcpAppRelay } from './acp-mcp-app-capture'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

export {
  AcpMcpAppCapture,
  acpScopedServerAliases,
  createAcpToolCallCloseHandler,
  type AcpMcpAppRelay
} from './acp-mcp-app-capture'
export {
  acpDispatchPromptWithMcpAppContext,
  acpLaneItemCloseHandler,
  AcpToolAppMetaTracker,
  buildAcpCompletedToolAppMeta,
  clearAcpMcpAppSession,
  closeAcpSessionWithMcpApps,
  observeAcpEmittedToolCallMeta,
  type AcpCompletedToolAppMeta,
  type AcpToolCallClosedHandler
} from './acp-mcp-app-meta'

const ACP_MCP_APP_CALL_TIMEOUT_MS = 5 * 60_000
const MAX_TOOLS_LIST_PAGES = 10

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const inFlightListings = new Map<string, Promise<void>>()

async function refreshServerTools(
  relay: AcpMcpAppRelay,
  sessionId: string,
  server: string
): Promise<void> {
  const key = `${sessionId}\0${server}`
  const existing = inFlightListings.get(key)
  if (existing) {
    return existing
  }
  const run = (async () => {
    let cursor: string | undefined
    for (let page = 0; page < MAX_TOOLS_LIST_PAGES; page += 1) {
      const reply = await relay.callMcpMethod(
        sessionId,
        server,
        'tools/list',
        cursor === undefined ? {} : { cursor },
        { timeoutMs: ACP_MCP_APP_RPC_TIMEOUT_MS }
      )
      const tools = isRecord(reply) && Array.isArray(reply.tools) ? reply.tools : []
      relay.mcpApps.recordToolsList(sessionId, server, tools, { append: page > 0 })
      const next = isRecord(reply) && typeof reply.nextCursor === 'string' ? reply.nextCursor : null
      if (!next || next === cursor) {
        break
      }
      cursor = next
    }
  })().finally(() => {
    if (inFlightListings.get(key) === run) {
      inFlightListings.delete(key)
    }
  })
  inFlightListings.set(key, run)
  return run
}

async function lookupAcpMcpTool(
  relay: AcpMcpAppRelay,
  sessionId: string,
  server: string,
  tool: string
): Promise<RelayMcpToolEntry | null> {
  if (!relay.mcpApps.isListingFresh(sessionId, server)) {
    await refreshServerTools(relay, sessionId, server)
  }
  return relay.mcpApps.getTool(sessionId, server, tool) ?? null
}

function assertLiveAcpSession(
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  sessionId: string,
  agentName: string
): void {
  const session = sessions.get(sessionId)
  if (!session || session.ended || !isAcpReadySession(session) || session.journalClosed !== null) {
    throw new Error(`${agentName} is not running in this chat. Send a message to start it again.`)
  }
}

/** An app reaches only its own server in a live ACP chat, with confirmation for non-read-only calls. */
export function createAcpMcpApps(
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  agentName: string,
  relay: AcpMcpAppRelay = botToolRelay
): StructuredAgentSessionMcpApps {
  return {
    callTool: async (sessionId, call) => {
      assertLiveAcpSession(sessions, sessionId, agentName)
      const entry = await lookupAcpMcpTool(relay, sessionId, call.server, call.tool)
      if (!entry || !entry.callableByApp) {
        throw new Error(`The app cannot call ${call.tool}.`)
      }
      if (!entry.readOnly && !call.confirmed) {
        // The tool's real name: a server-supplied title could make a destructive tool look harmless.
        throw new McpAppConfirmationRequired(call.tool)
      }
      const reply = await relay.callMcpMethod(
        sessionId,
        call.server,
        'tools/call',
        { name: call.tool, arguments: call.arguments },
        { timeoutMs: ACP_MCP_APP_CALL_TIMEOUT_MS }
      )
      const result = readMcpAppToolResult(reply)
      if (!result) {
        throw new Error(`${call.tool} returned no result.`)
      }
      return result
    },
    readResource: async (sessionId, read) => {
      assertLiveAcpSession(sessions, sessionId, agentName)
      return relay.callMcpMethod(
        sessionId,
        read.server,
        'resources/read',
        { uri: read.uri },
        { timeoutMs: ACP_MCP_APP_RPC_TIMEOUT_MS }
      )
    }
  }
}

export const createAcpAdapterMcpApps = (
  sessions: ReadonlyMap<string, AcpStructuredChild>,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'mcpAppRelay'>
): StructuredAgentSessionMcpApps =>
  createAcpMcpApps(sessions, acpAgentName(deps.spec.agent), deps.mcpAppRelay)
