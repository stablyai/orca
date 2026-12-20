import { randomUUID } from 'node:crypto'
import {
  readMcpAppToolResult,
  type McpResourceLink,
  type McpResourceLinkContent
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type { HostedMcpResourceTarget } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import { CODEX_MCP_RPC_TIMEOUT_MS, isRecord } from '../session-lifecycle/codex-mcp-server-status'

const MAX_LINKS_PER_RESULT = 16
const MAX_LIVE_LINKS = 256
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024

type LinkRoute = {
  threadId: string
  server: string
  uri: string
  scope?: { target: HostedMcpResourceTarget } | { environmentId: string }
}
type ResourceConnection = Pick<CodexAppServerConnection, 'closed' | 'request'>

// Only the app-server connection that observed the completed call can resolve its links.
const routes = new WeakMap<ResourceConnection, Map<string, LinkRoute>>()

export function hostedMcpResourceTarget(
  item: CodexThreadItem
): HostedMcpResourceTarget | undefined {
  if (item.server !== 'codex_apps' || item.environmentId != null || !isRecord(item.appContext)) {
    return undefined
  }
  const { connectorId, linkId } = item.appContext
  const requestedLinkId = isRecord(item.arguments) ? item.arguments.link_id : undefined
  if (
    typeof connectorId === 'string' &&
    connectorId.trim() &&
    typeof linkId === 'string' &&
    linkId.trim() &&
    !linkId.startsWith('synthetic_link::') &&
    (requestedLinkId == null || requestedLinkId === linkId)
  ) {
    return { connectorId, linkId }
  }
  return undefined
}

export function captureCodexResourceLinks(
  connection: ResourceConnection,
  threadId: string,
  item: CodexThreadItem
): McpResourceLink[] {
  const { server, environmentId } = item
  if (
    connection.closed ||
    item.type !== 'mcpToolCall' ||
    item.status !== 'completed' ||
    typeof server !== 'string' ||
    !server.trim() ||
    (environmentId != null && (typeof environmentId !== 'string' || !environmentId.trim()))
  ) {
    return []
  }
  const target = hostedMcpResourceTarget(item)
  if (server === 'codex_apps' && !target) {
    return []
  }
  const result = readMcpAppToolResult(item.result)
  if (!result || result.isError) {
    return []
  }
  const available = routes.get(connection) ?? new Map<string, LinkRoute>()
  routes.set(connection, available)
  const scope = target
    ? { target }
    : typeof environmentId === 'string'
      ? { environmentId }
      : undefined
  const links: McpResourceLink[] = []
  const seen = new Set<string>()
  for (const block of result.content) {
    if (links.length === MAX_LINKS_PER_RESULT) {
      break
    }
    if (
      !isRecord(block) ||
      block.type !== 'resource_link' ||
      typeof block.uri !== 'string' ||
      block.uri.length > 4096 ||
      !/^[a-z][a-z\d+.-]*:\S+$/i.test(block.uri) ||
      /^ui:/i.test(block.uri) ||
      seen.has(block.uri) ||
      typeof block.name !== 'string'
    ) {
      continue
    }
    seen.add(block.uri)
    const id = randomUUID()
    available.set(id, { threadId, server, uri: block.uri, scope })
    links.push({ id, name: sliceAtCodeUnitLimit(block.name.trim(), 200) || 'download' })
  }
  for (const oldest of available.keys()) {
    if (available.size <= MAX_LIVE_LINKS) {
      break
    }
    available.delete(oldest)
  }
  return links
}

export async function readCodexResourceLink(
  connection: ResourceConnection,
  threadId: string,
  id: string
): Promise<McpResourceLinkContent> {
  const route = routes.get(connection)?.get(id)
  if (connection.closed || route?.threadId !== threadId) {
    throw new Error('This resource link is no longer available. Ask the tool for a new link.')
  }
  const { server, uri, scope } = route
  const reply = await connection.request(
    'mcpServer/resource/read',
    { threadId, server, uri, ...scope },
    { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
  )
  const contents = isRecord(reply) && Array.isArray(reply.contents) ? reply.contents : []
  const file = contents.find((entry) => isRecord(entry) && entry.uri === uri)
  if (isRecord(file) && typeof file.blob === 'string' && file.text === undefined) {
    if (Buffer.byteLength(file.blob, 'base64') <= MAX_DOWNLOAD_BYTES) {
      return { content: file.blob, encoding: 'base64' }
    }
  } else if (isRecord(file) && typeof file.text === 'string' && file.blob === undefined) {
    if (Buffer.byteLength(file.text, 'utf8') <= MAX_DOWNLOAD_BYTES) {
      return { content: file.text, encoding: 'utf8' }
    }
  } else {
    throw new Error('The server did not return this resource.')
  }
  throw new Error('This resource is too large to download.')
}
