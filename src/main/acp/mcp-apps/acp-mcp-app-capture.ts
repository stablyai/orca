// Async MCP App snapshot capture for completed ACP tool calls (relay correlation + native `_meta.ui`).
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  mcpAppToolResourceUri,
  readMcpAppToolResult,
  type AgentJournalMcpApp,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import { relayToolPath } from '../../bots/tool-relay/bot-tool-relay-grants'
import type { RelayMcpAppStore } from '../../bots/tool-relay/bot-tool-relay-mcp-apps'
import {
  captureMcpAppSnapshot,
  type McpAppCaptureTarget
} from '../../native-chat/mcp-apps/mcp-app-snapshot'
import { writeMcpAppRow } from '../../native-chat/mcp-apps/mcp-app-row-write'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { McpServer } from '../generated/acp-protocol.generated'
import type { AcpCompletedToolAppMeta, AcpToolCallClosedHandler } from './acp-mcp-app-meta'

export const ACP_MCP_APP_RPC_TIMEOUT_MS = 30_000
const MAX_QUEUED_CAPTURES = 4
const MAX_REMEMBERED_CAPTURES = 256

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type AcpMcpAppRelay = {
  readonly mcpApps: RelayMcpAppStore
  callMcpMethod(
    chatSessionId: string,
    serverName: string,
    method: string,
    params: Record<string, unknown>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<unknown>
}

/** Extracts logical-to-scoped server name aliases (e.g. Antigravity's suffixed names) from launch servers. */
export function acpScopedServerAliases(
  mcpServers: readonly McpServer[] | undefined
): ReadonlyMap<string, readonly string[]> {
  const aliases = new Map<string, string[]>()
  for (const server of mcpServers ?? []) {
    if (!('url' in server) || typeof server.url !== 'string') {
      continue
    }
    try {
      const parsed = new URL(server.url)
      const logical = relayToolPath(`${parsed.pathname}${parsed.search}`)?.serverName
      if (logical && logical !== server.name) {
        const list = aliases.get(logical) ?? []
        if (!list.includes(server.name)) {
          list.push(server.name)
        }
        aliases.set(logical, list)
      }
    } catch {
      // Non-URL or non-relay server entries carry no aliases.
    }
  }
  return aliases
}

function resolveLogicalServerName(
  candidate: string,
  aliases: ReadonlyMap<string, readonly string[]>
): string {
  for (const [logical, scoped] of aliases) {
    if (logical === candidate || scoped.includes(candidate)) {
      return logical
    }
  }
  return candidate
}

function nativeMetaServerAndTool(
  meta: Record<string, unknown> | null | undefined,
  callName: string,
  aliases: ReadonlyMap<string, readonly string[]>
): { server: string; tool: string } | null {
  if (!meta) {
    return null
  }
  const ui = isRecord(meta.ui) ? meta.ui : null
  const rawServer =
    (typeof ui?.server === 'string' && ui.server) ||
    (typeof meta.server === 'string' && meta.server) ||
    (typeof meta.mcpServer === 'string' && meta.mcpServer) ||
    null
  if (!rawServer) {
    return null
  }
  const rawTool =
    (typeof ui?.tool === 'string' && ui.tool) ||
    (typeof meta.tool === 'string' && meta.tool) ||
    (typeof meta.toolName === 'string' && meta.toolName) ||
    callName
  return { server: resolveLogicalServerName(rawServer, aliases), tool: rawTool }
}

function fallbackMcpResultFromAcp(
  call: AgentJournalToolCallItem,
  meta: AcpCompletedToolAppMeta | undefined
): McpAppToolResult | null {
  if (meta?.rawOutput !== undefined) {
    const parsed = readMcpAppToolResult(meta.rawOutput)
    if (parsed) {
      return parsed
    }
  }
  if (meta?.content?.length) {
    const blocks = meta.content.flatMap((block) =>
      block.type === 'content' ? [block.content] : []
    )
    const parsed = readMcpAppToolResult(blocks)
    if (parsed && parsed.content.length > 0) {
      return parsed
    }
  }
  return call.output && call.output.head.length > 0 ? readMcpAppToolResult(call.output.head) : null
}

/** Snapshots the MCP App a completed ACP tool call rendered; any failure leaves the plain tool row. */
export class AcpMcpAppCapture {
  private queue: Promise<unknown> = Promise.resolve()
  private queued = 0
  private readonly captures = new BoundedMap<string, Promise<AgentJournalMcpApp | null>>({
    maxEntries: MAX_REMEMBERED_CAPTURES
  })

  constructor(
    private readonly sessionId: string,
    private readonly relay: AcpMcpAppRelay = botToolRelay,
    private readonly serverAliases: ReadonlyMap<string, readonly string[]> = new Map()
  ) {}

  observe(
    call: AgentJournalToolCallItem,
    meta: AcpCompletedToolAppMeta | undefined,
    attach: (mcpApp: AgentJournalMcpApp) => void
  ): void {
    if (call.state !== 'completed') {
      return
    }
    const callId = call.callId
    const existing = callId !== undefined ? this.captures.get(callId) : undefined
    if (existing) {
      void existing.then((mcpApp) => mcpApp && attach(mcpApp)).catch(() => {})
      return
    }
    // A full snapshot queue must not consume the relay capture; a later close can still match it.
    if (this.queued >= MAX_QUEUED_CAPTURES) {
      return
    }
    const input = meta?.wholeInput !== undefined ? meta.wholeInput : call.input
    const captured = this.relay.mcpApps.takeMatchingCall(this.sessionId, {
      names: [call.name, meta?.rawName, meta?.title],
      input,
      serverAliases: this.serverAliases
    })
    const nativeUri = mcpAppToolResourceUri(meta?.meta)
    let target: McpAppCaptureTarget | null = null
    if (captured) {
      target = {
        server: captured.serverName,
        tool: captured.toolName,
        resourceUri: nativeUri ?? captured.resourceUri,
        ...(captured.toolDefinition ? { toolDefinition: captured.toolDefinition } : {}),
        input: captured.arguments,
        result: captured.result
      }
    } else if (nativeUri) {
      const named = nativeMetaServerAndTool(meta?.meta, call.name, this.serverAliases)
      if (named && this.relay.mcpApps.getServer(this.sessionId, named.server)) {
        const listed = this.relay.mcpApps.getTool(this.sessionId, named.server, named.tool)
        target = {
          server: named.server,
          tool: named.tool,
          resourceUri: nativeUri,
          ...(listed?.definition ? { toolDefinition: listed.definition } : {}),
          input,
          result: fallbackMcpResultFromAcp(call, meta)
        }
      }
    }
    if (!target) {
      return
    }
    this.queued += 1
    const capturedTarget = target
    const run = this.queue.then(() =>
      captureMcpAppSnapshot(capturedTarget, (server, uri) =>
        this.relay.callMcpMethod(
          this.sessionId,
          server,
          'resources/read',
          { uri },
          { timeoutMs: ACP_MCP_APP_RPC_TIMEOUT_MS }
        )
      )
    )
    this.queue = run
      .catch(() => null)
      .finally(() => {
        this.queued -= 1
      })
    if (callId !== undefined) {
      this.captures.set(callId, run)
    }
    void run.then((mcpApp) => mcpApp && attach(mcpApp)).catch(() => {})
  }
}

/** Builds the lane callback that snapshots MCP Apps onto published completed ACP tool rows. */
export function createAcpToolCallCloseHandler(
  events: StructuredAgentSessionEventSink | undefined,
  sessionId: string,
  relay: AcpMcpAppRelay | undefined,
  mcpServers: readonly McpServer[] | undefined
): AcpToolCallClosedHandler {
  const capture = new AcpMcpAppCapture(sessionId, relay, acpScopedServerAliases(mcpServers))
  return ({ body, meta, identity, options }) => {
    if (events) {
      capture.observe(body, meta, (mcpApp) =>
        writeMcpAppRow(events, identity, { ...body, mcpApp }, options)
      )
    }
  }
}
