// Pure JSON-RPC helpers and tool-entry normalization for MCP Apps relay capture.
import {
  MCP_APP_MIME_TYPE,
  mcpAppToolCallableByApp,
  mcpAppToolResourceUri
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { RelayResponseObserver } from './bot-tool-relay-observed-response'

export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui'

const MAX_INITIALIZE_REQUEST_BYTES = 64 * 1024
const MAX_TOOL_DEFINITION_BYTES = 64 * 1024
const MAX_TOOL_CALL_REQUEST_BYTES = 512 * 1024
const MAX_INITIALIZE_CAPTURE_BYTES = 64 * 1024

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type RelayMcpToolEntry = {
  name: string
  callableByApp: boolean
  readOnly: boolean
  resourceUri: string | null
  /** Bounded definition kept only for tools that render an app. */
  definition?: Record<string, unknown>
}

function addUiExtensionToInitializeEntry(entry: unknown): unknown {
  if (!isRecord(entry) || entry.method !== 'initialize' || !isRecord(entry.params)) {
    return entry
  }
  const capabilities = isRecord(entry.params.capabilities) ? entry.params.capabilities : {}
  const extensions = isRecord(capabilities.extensions) ? capabilities.extensions : {}
  if (isRecord(extensions[MCP_APP_EXTENSION_ID])) {
    return entry
  }
  return {
    ...entry,
    params: {
      ...entry.params,
      capabilities: {
        ...capabilities,
        extensions: {
          ...extensions,
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] }
        }
      }
    }
  }
}

/** Advertises `io.modelcontextprotocol/ui` on relayed `initialize` requests when absent. */
export function withMcpAppInitializeCapability(body: Buffer): Buffer {
  if (
    body.length === 0 ||
    body.length > MAX_INITIALIZE_REQUEST_BYTES ||
    !body.includes('initialize')
  ) {
    return body
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    return body
  }
  if (!Array.isArray(parsed)) {
    const updated = addUiExtensionToInitializeEntry(parsed)
    return updated === parsed ? body : Buffer.from(JSON.stringify(updated), 'utf8')
  }
  let next: unknown[] | null = null
  for (let i = 0; i < parsed.length; i += 1) {
    const updated = addUiExtensionToInitializeEntry(parsed[i])
    if (updated !== parsed[i]) {
      next ??= [...parsed]
      next[i] = updated
    }
  }
  return next ? Buffer.from(JSON.stringify(next), 'utf8') : body
}

/** Extracts `tools/list` request IDs and whether each call is a paginated continuation. */
export function extractToolsListRequests(
  payload: unknown
): Map<string | number, { paginated: boolean }> {
  const requests = new Map<string | number, { paginated: boolean }>()
  for (const entry of Array.isArray(payload) ? payload : [payload]) {
    if (
      isRecord(entry) &&
      entry.method === 'tools/list' &&
      Object.hasOwn(entry, 'id') &&
      (typeof entry.id === 'string' || typeof entry.id === 'number')
    ) {
      requests.set(entry.id, {
        paginated: isRecord(entry.params) && entry.params.cursor !== undefined
      })
    }
  }
  return requests
}

/** Extracts `tools/call` request IDs, tool names, and arguments from a JSON-RPC request or batch. */
export function extractToolsCallRequests(
  payload: unknown
): Map<string | number, { name: string; arguments: unknown }> {
  const requests = new Map<string | number, { name: string; arguments: unknown }>()
  for (const entry of Array.isArray(payload) ? payload : [payload]) {
    if (
      isRecord(entry) &&
      entry.method === 'tools/call' &&
      Object.hasOwn(entry, 'id') &&
      (typeof entry.id === 'string' || typeof entry.id === 'number') &&
      isRecord(entry.params) &&
      typeof entry.params.name === 'string' &&
      entry.params.name.length > 0
    ) {
      requests.set(entry.id, {
        name: entry.params.name,
        arguments: entry.params.arguments ?? {}
      })
    }
  }
  return requests
}

/** Extracts the negotiated `protocolVersion` from an `initialize` request or response payload. */
export function extractInitializeProtocolVersion(payload: unknown): string | null {
  for (const entry of Array.isArray(payload) ? payload : [payload]) {
    if (!isRecord(entry)) {
      continue
    }
    if (
      entry.method === 'initialize' &&
      isRecord(entry.params) &&
      typeof entry.params.protocolVersion === 'string'
    ) {
      return entry.params.protocolVersion
    }
    if (isRecord(entry.result) && typeof entry.result.protocolVersion === 'string') {
      return entry.result.protocolVersion
    }
  }
  return null
}

function boundedToolDefinition(tool: Record<string, unknown>): Record<string, unknown> | undefined {
  try {
    if (Buffer.byteLength(JSON.stringify(tool), 'utf8') <= MAX_TOOL_DEFINITION_BYTES) {
      return tool
    }
  } catch {
    return undefined
  }
  const minimal: Record<string, unknown> = {
    name: tool.name,
    ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
    inputSchema: { type: 'object' },
    ...(isRecord(tool._meta) ? { _meta: tool._meta } : {}),
    ...(isRecord(tool.annotations) ? { annotations: tool.annotations } : {})
  }
  try {
    return Buffer.byteLength(JSON.stringify(minimal), 'utf8') <= MAX_TOOL_DEFINITION_BYTES
      ? minimal
      : undefined
  } catch {
    return undefined
  }
}

export function parseRelayMcpToolEntry(raw: unknown): RelayMcpToolEntry | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name.length === 0) {
    return null
  }
  const resourceUri = mcpAppToolResourceUri(raw._meta)
  const annotations = isRecord(raw.annotations) ? raw.annotations : {}
  const definition = resourceUri ? boundedToolDefinition(raw) : undefined
  return {
    name: raw.name,
    callableByApp: mcpAppToolCallableByApp(raw._meta),
    readOnly: annotations.readOnlyHint === true,
    resourceUri,
    ...(definition ? { definition } : {})
  }
}

export function mayObserveRelayRequest(body: Buffer, observer: RelayResponseObserver): boolean {
  return (
    (body.length <= MAX_TOOL_CALL_REQUEST_BYTES &&
      (body.includes('tools/call') || body.includes('tools\\/call'))) ||
    (observer.onInitializeResult !== undefined &&
      body.length <= MAX_INITIALIZE_CAPTURE_BYTES &&
      body.includes('initialize'))
  )
}

export function observeToolsListResponses(
  parsed: unknown,
  matchedIds: ReadonlySet<string | number>,
  listRequests: ReadonlyMap<string | number, { paginated: boolean }>,
  observer: RelayResponseObserver
): void {
  for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isRecord(entry) || Object.hasOwn(entry, 'method') || !Object.hasOwn(entry, 'id')) {
      continue
    }
    const id = entry.id
    const meta = typeof id === 'string' || typeof id === 'number' ? listRequests.get(id) : undefined
    if (
      meta &&
      matchedIds.has(id as string | number) &&
      isRecord(entry.result) &&
      Array.isArray(entry.result.tools)
    ) {
      observer.onToolsList(entry.result.tools, meta.paginated)
    }
  }
}

export function observeToolCallResponses(
  parsed: unknown,
  matchedIds: ReadonlySet<string | number>,
  callRequests: ReadonlyMap<string | number, { name: string; arguments: unknown }>,
  observer: RelayResponseObserver
): void {
  for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isRecord(entry) || Object.hasOwn(entry, 'method') || !Object.hasOwn(entry, 'id')) {
      continue
    }
    const id = entry.id
    const call = typeof id === 'string' || typeof id === 'number' ? callRequests.get(id) : undefined
    if (
      call &&
      matchedIds.has(id as string | number) &&
      Object.hasOwn(entry, 'result') &&
      entry.result !== undefined
    ) {
      observer.onToolCallResult(call.name, call.arguments, entry.result)
    }
  }
}

export function parseSseEventJson(rawEvent: Buffer, stripLeadingBom: boolean): unknown {
  const rawText = rawEvent.toString('utf8')
  const text = stripLeadingBom && rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText
  const separator = /(\r\n|\r|\n){2}$/.exec(text)?.[0] ?? ''
  const dataLines = (separator ? text.slice(0, -separator.length) : text)
    .split(/\r\n|\r|\n/)
    .flatMap((line) => (line.startsWith('data:') ? [line.slice(line[5] === ' ' ? 6 : 5)] : []))
  if (dataLines.length === 0) {
    return null
  }
  try {
    return JSON.parse(dataLines.join('\n'))
  } catch {
    return null
  }
}
