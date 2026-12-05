// What a client may ask about a view: its document and data, a tool call, a resource read.

import {
  MCP_APP_VIEW_HTML_PAGE_CHARS,
  readMcpAppViewDocument,
  type AgentSessionCallMcpAppViewToolResult,
  type AgentSessionMcpAppViewCallError,
  type AgentSessionReadMcpAppViewResourceResult,
  type AgentSessionReadMcpAppViewResult,
  type McpAppViewDocument,
  type McpAppViewRecord
} from '../../../shared/mcp-apps/mcp-app-view-record'
import {
  mcpAppViewBackendFailure,
  type McpAppViewBackend,
  type McpAppViewBackendError
} from './mcp-app-view-backend'
import type { McpAppViewStore } from './mcp-app-view-store'

export type McpAppViewServiceDeps = {
  store: McpAppViewStore
  /** The chat's running agent, or null when it is at rest or cannot serve views. */
  backend: McpAppViewBackend | null
}

type CallFailure = { ok: false; error: AgentSessionMcpAppViewCallError; message?: string }

function callFailure(error: McpAppViewBackendError): CallFailure {
  return { ok: false, error: error.reason, ...(error.message ? { message: error.message } : {}) }
}

/** Reads the view's document through the agent the first time, and keeps it with the record. */
async function documentOf(
  deps: McpAppViewServiceDeps,
  record: McpAppViewRecord
): Promise<McpAppViewDocument | AgentSessionReadMcpAppViewResult> {
  if (record.document) {
    return record.document
  }
  const { backend } = deps
  if (!backend) {
    return { ok: false, error: 'not_running' }
  }
  let contents: unknown
  try {
    contents = await backend.readView(record.server, record.resourceUri, record.callId)
  } catch (error) {
    const { reason } = mcpAppViewBackendFailure(error)
    return {
      ok: false,
      error: reason === 'not_running' || reason === 'unsupported' ? reason : 'resource_unavailable'
    }
  }
  const read = readMcpAppViewDocument(contents, record.resourceUri)
  if (!read.ok) {
    return read
  }
  // The tool's own definition gives the view its `toolInfo`; a view draws without it.
  const definition = await backend
    .listTools(record.server)
    .then((tools) => tools.find((tool) => tool.name === record.tool)?.definition)
    .catch(() => undefined)
  await deps.store
    .update(record.sessionId, record.callId, (current) =>
      current
        ? {
            ...current,
            document: read.document,
            ...(definition && !current.toolDefinition ? { toolDefinition: definition } : {})
          }
        : null
    )
    .catch(() => undefined)
  if (definition && !record.toolDefinition) {
    record.toolDefinition = definition
  }
  return read.document
}

export async function readMcpAppView(
  deps: McpAppViewServiceDeps,
  input: { sessionId: string; callId: string; htmlOffset?: number; withoutHtml?: boolean }
): Promise<AgentSessionReadMcpAppViewResult> {
  const record = await deps.store.read(input.sessionId, input.callId)
  if (!record) {
    return { ok: false, error: 'not_found' }
  }
  const document = await documentOf(deps, record)
  if ('ok' in document) {
    return document
  }
  const offset = input.htmlOffset ?? 0
  const page = input.withoutHtml
    ? ''
    : document.html.slice(offset, offset + MCP_APP_VIEW_HTML_PAGE_CHARS)
  if (offset > 0) {
    return { ok: true, htmlPage: page }
  }
  return {
    ok: true,
    view: {
      server: record.server,
      tool: record.tool,
      resourceUri: record.resourceUri,
      input: record.input,
      result: record.result,
      ...(record.cancelled ? { cancelled: true } : {}),
      ...(record.resultTooLarge ? { resultTooLarge: true } : {}),
      ...(record.toolDefinition ? { toolDefinition: record.toolDefinition } : {}),
      ...document,
      html: page,
      htmlLength: document.html.length,
      canCallTools: deps.backend?.canCallTools === true,
      canReadResources: deps.backend?.canReadResources === true
    }
  }
}

/** A view calls only tools of its own server that the server opened to views. */
export async function callMcpAppViewTool(
  deps: McpAppViewServiceDeps,
  input: { sessionId: string; callId: string; name: string; arguments?: Record<string, unknown> }
): Promise<AgentSessionCallMcpAppViewToolResult> {
  const record = await deps.store.read(input.sessionId, input.callId)
  if (!record) {
    return { ok: false, error: 'not_found' }
  }
  const { backend } = deps
  if (!backend) {
    return { ok: false, error: 'not_running' }
  }
  if (!backend.canCallTools) {
    return { ok: false, error: 'unsupported' }
  }
  try {
    const tools = await backend.listTools(record.server)
    const tool = tools.find((entry) => entry.name === input.name)
    if (!tool?.ui.visibility.includes('app')) {
      return { ok: false, error: 'not_allowed' }
    }
    const access = { modelCanCall: tool.ui.visibility.includes('model') }
    return {
      ok: true,
      result: await backend.callTool(record.server, tool.name, input.arguments, access)
    }
  } catch (error) {
    return callFailure(mcpAppViewBackendFailure(error))
  }
}

export async function readMcpAppViewResource(
  deps: McpAppViewServiceDeps,
  input: { sessionId: string; callId: string; uri: string }
): Promise<AgentSessionReadMcpAppViewResourceResult> {
  const record = await deps.store.read(input.sessionId, input.callId)
  if (!record) {
    return { ok: false, error: 'not_found' }
  }
  const { backend } = deps
  if (!backend) {
    return { ok: false, error: 'not_running' }
  }
  if (!backend.canReadResources) {
    return { ok: false, error: 'unsupported' }
  }
  try {
    const contents = await backend.readResource(record.server, input.uri)
    return { ok: true, contents: Array.isArray(contents) ? contents : [] }
  } catch (error) {
    return callFailure(mcpAppViewBackendFailure(error))
  }
}
