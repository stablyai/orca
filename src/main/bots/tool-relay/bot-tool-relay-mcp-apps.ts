// Per-chat bounded MCP Apps metadata and CallToolResult capture store for Orca's MCP relay.
import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  mcpAppToolResourceUri,
  readMcpAppToolResult,
  type McpAppToolResult
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { scoreMcpToolNameMatch, scoreToolArguments } from './bot-tool-relay-mcp-apps-match'
import { parseRelayMcpToolEntry, type RelayMcpToolEntry } from './bot-tool-relay-mcp-apps-protocol'

export {
  extractInitializeProtocolVersion,
  extractToolsCallRequests,
  extractToolsListRequests,
  MCP_APP_EXTENSION_ID,
  withMcpAppInitializeCapability,
  type RelayMcpToolEntry
} from './bot-tool-relay-mcp-apps-protocol'
export { scoreMcpToolNameMatch } from './bot-tool-relay-mcp-apps-match'

export const MCP_APP_LISTING_TTL_MS = 30_000

const MAX_CHATS = 256
const MAX_SERVERS_PER_CHAT = 64
const MAX_TOOLS_PER_SERVER = 512
const MAX_PENDING_CALLS_PER_CHAT = 32
const CAPTURE_TTL_MS = 5 * 60_000

export type RelayMcpServerTarget =
  | {
      kind: 'http'
      owner: string
      scope: 'bot' | 'host'
      folder: string
      credentialId: string
      mcpSessionId: string | null
      protocolVersion: string | null
    }
  | {
      kind: 'shared-process'
      owner: string
      scope: 'host'
      folder: string
      serverId: string
    }

export type RelayMcpServerEntry = {
  serverName: string
  target: RelayMcpServerTarget
  listedAt: number
  hasAppTools: boolean
  tools: Map<string, RelayMcpToolEntry>
}

export type CapturedRelayToolCall = {
  serverName: string
  toolName: string
  resourceUri: string
  toolDefinition?: Record<string, unknown>
  arguments: unknown
  result: McpAppToolResult
  capturedAt: number
}

export type RelayMcpCallMatchQuery = {
  names: readonly (string | null | undefined)[]
  input: unknown
  /** Optional map from logical server name to agent-scoped aliases (e.g. Antigravity suffixes). */
  serverAliases?: ReadonlyMap<string, readonly string[]>
  now?: number
}

type ChatMcpAppState = {
  servers: Map<string, RelayMcpServerEntry>
  pendingCalls: CapturedRelayToolCall[]
}

export class RelayMcpAppStore {
  private readonly chats = new BoundedMap<string, ChatMcpAppState>({ maxEntries: MAX_CHATS })

  private ensureChat(chatSessionId: string): ChatMcpAppState {
    let chat = this.chats.get(chatSessionId)
    if (!chat) {
      chat = { servers: new Map(), pendingCalls: [] }
      this.chats.set(chatSessionId, chat)
    }
    return chat
  }

  registerServer(
    chatSessionId: string,
    serverName: string,
    target: RelayMcpServerTarget
  ): RelayMcpServerEntry {
    const chat = this.ensureChat(chatSessionId)
    let entry = chat.servers.get(serverName)
    if (entry) {
      entry.target =
        entry.target.kind === 'http' && target.kind === 'http'
          ? {
              ...target,
              mcpSessionId: target.mcpSessionId ?? entry.target.mcpSessionId,
              protocolVersion: target.protocolVersion ?? entry.target.protocolVersion
            }
          : target
      return entry
    }
    if (chat.servers.size >= MAX_SERVERS_PER_CHAT) {
      const oldest = chat.servers.keys().next().value
      if (oldest !== undefined) {
        chat.servers.delete(oldest)
      }
    }
    entry = {
      serverName,
      target,
      listedAt: Number.NEGATIVE_INFINITY,
      hasAppTools: false,
      tools: new Map()
    }
    chat.servers.set(serverName, entry)
    return entry
  }

  updateHttpSession(
    chatSessionId: string,
    serverName: string,
    update: { mcpSessionId?: string | null; protocolVersion?: string | null }
  ): void {
    const entry = this.chats.get(chatSessionId)?.servers.get(serverName)
    if (!entry || entry.target.kind !== 'http') {
      return
    }
    if (update.mcpSessionId != null) {
      entry.target.mcpSessionId = update.mcpSessionId
    }
    if (update.protocolVersion != null) {
      entry.target.protocolVersion = update.protocolVersion
    }
  }

  clearHttpSession(chatSessionId: string, serverName: string, mcpSessionId: string): void {
    const entry = this.chats.get(chatSessionId)?.servers.get(serverName)
    if (entry?.target.kind === 'http' && entry.target.mcpSessionId === mcpSessionId) {
      entry.target.mcpSessionId = null
    }
  }

  recordToolsList(
    chatSessionId: string,
    serverName: string,
    rawTools: readonly unknown[],
    options: { append?: boolean; now?: number } = {}
  ): void {
    const entry = this.chats.get(chatSessionId)?.servers.get(serverName)
    if (!entry) {
      return
    }
    if (!options.append) {
      entry.tools.clear()
      entry.hasAppTools = false
    }
    for (const raw of rawTools) {
      if (entry.tools.size >= MAX_TOOLS_PER_SERVER) {
        break
      }
      const parsed = parseRelayMcpToolEntry(raw)
      if (!parsed) {
        continue
      }
      entry.tools.set(parsed.name, parsed)
      if (parsed.resourceUri !== null) {
        entry.hasAppTools = true
      }
    }
    entry.listedAt = options.now ?? Date.now()
  }

  /** True when the server declared app tools, or has not yet reported a `tools/list` in this run. */
  shouldInspectToolCall(chatSessionId: string, serverName: string, toolName?: string): boolean {
    const entry = this.chats.get(chatSessionId)?.servers.get(serverName)
    if (!entry) {
      return false
    }
    if (entry.listedAt === Number.NEGATIVE_INFINITY) {
      return true
    }
    return (
      entry.hasAppTools &&
      (toolName === undefined || entry.tools.get(toolName)?.resourceUri != null)
    )
  }

  recordToolCall(
    chatSessionId: string,
    serverName: string,
    call: { toolName: string; arguments: unknown; rawResult: unknown; now?: number }
  ): boolean {
    const chat = this.chats.get(chatSessionId)
    const server = chat?.servers.get(serverName)
    const result = chat && server ? readMcpAppToolResult(call.rawResult) : null
    if (!chat || !server || !result) {
      return false
    }
    const tool = server.tools.get(call.toolName)
    const resourceUri = tool?.resourceUri ?? mcpAppToolResourceUri(result._meta)
    if (!resourceUri) {
      return false
    }
    const now = call.now ?? Date.now()
    this.pruneExpired(chat, now)
    chat.pendingCalls.push({
      serverName,
      toolName: call.toolName,
      resourceUri,
      ...(tool?.definition ? { toolDefinition: tool.definition } : {}),
      arguments: call.arguments,
      result,
      capturedAt: now
    })
    while (chat.pendingCalls.length > MAX_PENDING_CALLS_PER_CHAT) {
      chat.pendingCalls.shift()
    }
    return true
  }

  /** Consumes and returns the best-matching captured relay call for a completed ACP tool call. */
  takeMatchingCall(
    chatSessionId: string,
    query: RelayMcpCallMatchQuery
  ): CapturedRelayToolCall | null {
    const chat = this.chats.get(chatSessionId)
    if (!chat || chat.pendingCalls.length === 0) {
      return null
    }
    this.pruneExpired(chat, query.now ?? Date.now())
    let bestIndex = -1
    let bestInputScore = Number.NEGATIVE_INFINITY
    let bestNameScore = 0
    for (let i = 0; i < chat.pendingCalls.length; i += 1) {
      const candidate = chat.pendingCalls[i]!
      const aliases = query.serverAliases?.get(candidate.serverName)
      let nameScore = 0
      for (const name of query.names) {
        if (typeof name === 'string' && name.length > 0) {
          nameScore = Math.max(
            nameScore,
            scoreMcpToolNameMatch(name, candidate.serverName, candidate.toolName, aliases)
          )
        }
      }
      if (nameScore === 0) {
        continue
      }
      const inputScore = scoreToolArguments(query.input, candidate.arguments)
      // Contradictory arguments are a different call. Leave the capture for the tool that owns it.
      if (inputScore < 0) {
        continue
      }
      if (
        bestIndex === -1 ||
        inputScore > bestInputScore ||
        (inputScore === bestInputScore && nameScore > bestNameScore)
      ) {
        bestIndex = i
        bestInputScore = inputScore
        bestNameScore = nameScore
      }
    }
    return bestIndex === -1 ? null : (chat.pendingCalls.splice(bestIndex, 1)[0] ?? null)
  }

  getServer = (chatSessionId: string, serverName: string) =>
    this.chats.get(chatSessionId)?.servers.get(serverName)

  getTool = (chatSessionId: string, serverName: string, toolName: string) =>
    this.chats.get(chatSessionId)?.servers.get(serverName)?.tools.get(toolName)

  isListingFresh(chatSessionId: string, serverName: string, now = Date.now()): boolean {
    const entry = this.chats.get(chatSessionId)?.servers.get(serverName)
    return entry !== undefined && now - entry.listedAt < MCP_APP_LISTING_TTL_MS
  }

  clearSession = (chatSessionId: string) => void this.chats.delete(chatSessionId)
  clear = () => this.chats.clear()

  clearCredential(folder: string, credentialId: string): void {
    this.purgeServers(
      (s) =>
        s.target.kind === 'http' &&
        s.target.folder === folder &&
        s.target.credentialId === credentialId
    )
  }

  clearOwner(owner: string, hostOnly = false): void {
    this.purgeServers((s) => s.target.owner === owner && (!hostOnly || s.target.scope === 'host'))
  }

  private purgeServers(predicate: (server: RelayMcpServerEntry) => boolean): void {
    const emptyChats: string[] = []
    for (const chatId of this.chats.keys()) {
      const chat = this.chats.peek(chatId)
      if (!chat) {
        continue
      }
      for (const [name, server] of chat.servers) {
        if (predicate(server)) {
          chat.servers.delete(name)
          chat.pendingCalls = chat.pendingCalls.filter((call) => call.serverName !== name)
        }
      }
      if (chat.servers.size === 0 && chat.pendingCalls.length === 0) {
        emptyChats.push(chatId)
      }
    }
    for (const chatId of emptyChats) {
      this.chats.delete(chatId)
    }
  }

  private pruneExpired(chat: ChatMcpAppState, now: number): void {
    if (chat.pendingCalls.length > 0) {
      chat.pendingCalls = chat.pendingCalls.filter(
        (call) => now - call.capturedAt <= CAPTURE_TTL_MS
      )
    }
  }
}
