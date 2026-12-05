// A view is read from the host that runs its chat; the document never changes for a call, so it is
// kept here and later reads ask only for the call's input and result.

import * as z from 'zod'
import {
  MCP_APP_VIEW_HTML_MAX_BYTES,
  type AgentSessionMcpAppView,
  type McpAppToolResult
} from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

export type MobileNativeChatMcpAppViewRead =
  | { kind: 'ready'; view: AgentSessionMcpAppView }
  /** The host's refusal, by its own name for it (a newer host may know more names). */
  | { kind: 'refused'; error: string }
  /** No verdict on the view: the host did not answer. */
  | { kind: 'unreachable' }

export type MobileNativeChatMcpAppViewCall =
  | { ok: true; result: McpAppToolResult }
  | { ok: false; error: string; message?: string }

const READ_TIMEOUT_MS = 30_000
// A view's tool call may wait for the person to answer a permission ask on the host.
const CALL_TIMEOUT_MS = 10 * 60_000 + 15_000
const MAX_KEPT_DOCUMENTS = 6
const MAX_KEPT_CHARS = 8 * 1024 * 1024
// The host's own codes for what the card then says, never shown as they are.
const HOST_UNSUPPORTED = 'unsupported'
const CALL_FAILED = 'failed'

const toolResultSchema = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  _meta: z.unknown().optional(),
  isError: z.boolean().optional()
})
const domainsSchema = z.array(z.string()).optional()
const refusalSchema = z.object({
  ok: z.literal(false),
  error: z.string(),
  message: z.string().optional()
})

const viewReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    view: z.object({
      server: z.string(),
      tool: z.string(),
      resourceUri: z.string(),
      html: z.string().max(MCP_APP_VIEW_HTML_MAX_BYTES),
      htmlLength: z.number().int().nonnegative().max(MCP_APP_VIEW_HTML_MAX_BYTES),
      input: z.unknown(),
      result: toolResultSchema.nullable(),
      cancelled: z.literal(true).optional(),
      resultTooLarge: z.literal(true).optional(),
      toolDefinition: z
        .object({
          name: z.string(),
          title: z.string().optional(),
          description: z.string().optional(),
          inputSchema: z.unknown().optional()
        })
        .optional(),
      csp: z
        .object({
          connectDomains: domainsSchema,
          resourceDomains: domainsSchema,
          frameDomains: domainsSchema,
          baseUriDomains: domainsSchema
        })
        .optional(),
      prefersBorder: z.boolean().optional(),
      canCallTools: z.boolean(),
      canReadResources: z.boolean()
    })
  }),
  z.object({ ok: z.literal(true), htmlPage: z.string().max(MCP_APP_VIEW_HTML_MAX_BYTES) }),
  refusalSchema
])

const viewRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-mcp-app-view',
    method: 'agentSession.readMcpAppView',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('native-chat-mcp-app-view', viewReplySchema)
  })
)

const viewToolCall = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.call-mcp-app-view-tool',
    method: 'agentSession.callMcpAppViewTool',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'native-chat-mcp-app-view-call',
      z.union([z.object({ ok: z.literal(true), result: toolResultSchema }), refusalSchema])
    )
  })
)

const viewResourceRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-mcp-app-view-resource',
    method: 'agentSession.readMcpAppViewResource',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'native-chat-mcp-app-view-resource',
      z.union([z.object({ ok: z.literal(true), contents: z.array(z.unknown()) }), refusalSchema])
    )
  })
)

const documents = new Map<string, string>()
// Key by paired client so colliding session ids on different hosts cannot share documents.
const clientKeys = new WeakMap<object, number>()
let nextClientKey = 0

export function mobileNativeChatMcpAppViewKey(
  source: MobileNativeChatMcpAppViewSource,
  callId: string
): string {
  let clientKey = clientKeys.get(source.client)
  if (clientKey === undefined) {
    nextClientKey += 1
    clientKey = nextClientKey
    clientKeys.set(source.client, clientKey)
  }
  return JSON.stringify([clientKey, source.sessionId, callId])
}

function keep(key: string, html: string): void {
  documents.delete(key)
  documents.set(key, html)
  let chars = 0
  for (const kept of documents.values()) {
    chars += kept.length
  }
  for (const [oldestKey, oldest] of documents) {
    if (documents.size <= MAX_KEPT_DOCUMENTS && chars <= MAX_KEPT_CHARS) {
      break
    }
    documents.delete(oldestKey)
    chars -= oldest.length
  }
}

type ViewReply = z.output<typeof viewReplySchema>

async function ask(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  extra: { htmlOffset?: number; withoutHtml?: boolean }
): Promise<ViewReply | { unavailable: true } | null> {
  const response = await viewRead.request(
    source.client,
    { sessionId: source.sessionId, callId, ...extra },
    { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
  )
  if (!response.ok && isMobileMethodUnavailableError(response.error.code, response.error.message)) {
    return { unavailable: true }
  }
  return viewRead.interpret(response)
}

async function readOnce(
  source: MobileNativeChatMcpAppViewSource,
  callId: string
): Promise<MobileNativeChatMcpAppViewRead> {
  const key = mobileNativeChatMcpAppViewKey(source, callId)
  const kept = documents.get(key)
  const reply = await ask(source, callId, kept === undefined ? {} : { withoutHtml: true })
  if (reply === null) {
    return { kind: 'unreachable' }
  }
  if ('unavailable' in reply) {
    // An older host (its mobile allow-list answers `forbidden`): asking again will not help.
    return { kind: 'refused', error: HOST_UNSUPPORTED }
  }
  if (!reply.ok) {
    return { kind: 'refused', error: reply.error }
  }
  if (!('view' in reply)) {
    return { kind: 'unreachable' }
  }
  const view = { ...reply.view, input: reply.view.input ?? null }
  if (kept !== undefined) {
    if (kept.length === view.htmlLength) {
      keep(key, kept)
      return { kind: 'ready', view: { ...view, html: kept } }
    }
    // The kept document is not the one the host holds: read it whole.
    documents.delete(key)
    return readOnce(source, callId)
  }
  let html = view.html
  while (html.length < view.htmlLength) {
    const page = await ask(source, callId, { htmlOffset: html.length })
    if (!page || !('ok' in page) || !page.ok || !('htmlPage' in page) || page.htmlPage === '') {
      return { kind: 'unreachable' }
    }
    html += page.htmlPage
  }
  keep(key, html)
  return { kind: 'ready', view: { ...view, html } }
}

export function readMobileNativeChatMcpAppView(
  source: MobileNativeChatMcpAppViewSource,
  callId: string
): Promise<MobileNativeChatMcpAppViewRead> {
  return readOnce(source, callId).catch((): MobileNativeChatMcpAppViewRead => ({
    kind: 'unreachable'
  }))
}

export async function callMobileNativeChatMcpAppViewTool(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  name: string,
  args: Record<string, unknown> | undefined
): Promise<MobileNativeChatMcpAppViewCall> {
  try {
    const response = await viewToolCall.request(
      source.client,
      { sessionId: source.sessionId, callId, name, ...(args ? { arguments: args } : {}) },
      { timeoutMs: CALL_TIMEOUT_MS, budgetSpansConnect: true }
    )
    return viewToolCall.interpret(response) ?? { ok: false, error: CALL_FAILED }
  } catch {
    return { ok: false, error: CALL_FAILED }
  }
}

export async function readMobileNativeChatMcpAppViewResource(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  uri: string
): Promise<{ ok: true; contents: unknown[] } | { ok: false; error: string; message?: string }> {
  try {
    const response = await viewResourceRead.request(
      source.client,
      { sessionId: source.sessionId, callId, uri },
      { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
    )
    return viewResourceRead.interpret(response) ?? { ok: false, error: CALL_FAILED }
  } catch {
    return { ok: false, error: CALL_FAILED }
  }
}
