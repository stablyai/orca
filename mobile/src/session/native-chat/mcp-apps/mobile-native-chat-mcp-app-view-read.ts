import * as z from 'zod'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { readMcpAppPages } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-document-pages'
import {
  MCP_APP_MAX_HTML_BYTES,
  type McpAppSnapshot,
  type McpAppToolResult
} from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import {
  mobileMcpAppRow,
  type MobileNativeChatMcpAppViewSource
} from './mobile-native-chat-mcp-app-view-source'

export type MobileNativeChatMcpAppViewRead =
  | { kind: 'ready'; view: McpAppSnapshot }
  /** The host's refusal, by its own name for it (a newer host may know more names). */
  | { kind: 'refused'; error: string }
  /** No verdict on the view: the host did not answer. */
  | { kind: 'unreachable' }

export type MobileNativeChatMcpAppViewCall =
  | { ok: true; result: McpAppToolResult; receipt?: string }
  | {
      ok: false
      code: 'desktop-required' | 'unknown' | 'failed'
      receipt?: string
      previousTool?: string
      message?: string
    }

const UNSUPPORTED_VIEW = 'unsupported'
const READ_TIMEOUT_MS = 30_000
// A view's tool call may wait for the person to answer a permission ask on the host.
const CALL_TIMEOUT_MS = 10 * 60_000 + 15_000

const record = z.record(z.string(), z.unknown())
const toolResult = z.object({
  content: z.array(z.unknown()),
  structuredContent: record.optional(),
  _meta: record.optional(),
  isError: z.boolean().optional()
})
const failure = z.object({
  ok: z.literal(false),
  message: z.string(),
  receipt: z.string().uuid().optional(),
  unknownOutcome: z.boolean().optional(),
  attemptId: z.string().uuid().optional(),
  previousTool: z.string().max(512).optional(),
  confirm: z.object({ tool: z.string() }).optional()
})
const domains = z.array(z.string()).optional()
const snapshot = z.object({
  html: z.string().max(MCP_APP_MAX_HTML_BYTES),
  input: z.unknown(),
  result: toolResult.nullable(),
  cancelled: z.string().optional(),
  preview: z.boolean().optional(),
  toolsDisabled: z.boolean().optional(),
  unavailable: z.boolean().optional(),
  verifiedResources: z.boolean().optional(),
  tool: record.optional(),
  csp: z
    .object({ connectDomains: domains, resourceDomains: domains, baseUriDomains: domains })
    .optional()
})
const viewRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-mcp-app-view',
    method: 'agentSession.mcpAppDocument',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'native-chat-mcp-app-view',
      z.union([
        z.object({
          ok: z.literal(true),
          snapshot,
          legacyRow: z.string().min(1).max(64).optional(),
          supportsAttemptId: z.literal(true).optional(),
          htmlLength: z.number().optional(),
          revision: z.string().optional()
        }),
        z.object({ ok: z.literal(false), reason: z.enum(['gone', 'not-an-app']) })
      ])
    )
  })
)
const viewToolCall = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.call-mcp-app-view-tool',
    method: 'agentSession.mcpAppCallTool',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'native-chat-mcp-app-view-call',
      z.union([
        z.object({ ok: z.literal(true), value: toolResult, receipt: z.string().uuid().optional() }),
        failure
      ])
    )
  })
)
const viewResourceRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentSession.read-mcp-app-view-resource',
    method: 'agentSession.mcpAppReadResource',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'native-chat-mcp-app-view-resource',
      z.union([
        z.object({ ok: z.literal(true), value: z.object({ contents: z.array(z.unknown()) }) }),
        failure
      ])
    )
  })
)

export async function checkMobileMcpAppPreview(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  revision: string | undefined,
  viewId: string | undefined
) {
  const response = await viewRead.request(
    source.client,
    { ...mobileMcpAppRow(source, itemId, viewId), revision, checkPreview: true },
    { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
  )
  const reply = viewRead.interpret(response)
  return reply?.ok ? reply.snapshot : undefined
}

// Older hosts reject new parameters; never retry a tool to negotiate support.
const attemptHosts = new WeakSet<MobileNativeChatMcpAppViewSource['client']>()
export async function readMobileNativeChatMcpAppView(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  revision: string | undefined,
  viewId: string | undefined
): Promise<MobileNativeChatMcpAppViewRead> {
  if (!viewId && !source.legacyRow) {
    return { kind: 'refused', error: UNSUPPORTED_VIEW }
  }
  let error = 'not_found'
  try {
    const view = await readMcpAppPages(revision, async (page) => {
      const response = await viewRead.request(
        source.client,
        { ...mobileMcpAppRow(source, itemId, viewId), ...page },
        { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
      )
      const refusal = response.ok ? undefined : response.error
      if (refusal && isMobileMethodUnavailableError(refusal.code, refusal.message)) {
        error = UNSUPPORTED_VIEW
        return { ok: false, reason: 'gone' }
      }
      const reply = viewRead.interpret(response)
      if (!reply) {
        throw new Error('No app document reply.')
      }
      if (reply.ok && !viewId && reply.legacyRow !== source.legacyRow) {
        error = reply.legacyRow ? 'not_found' : UNSUPPORTED_VIEW
        return { ok: false, reason: 'not-an-app' }
      }
      if (reply.ok && !page.htmlOffset) {
        if (reply.supportsAttemptId) {
          attemptHosts.add(source.client)
        } else {
          attemptHosts.delete(source.client)
        }
      }
      return reply
    })
    return view ? { kind: 'ready', view } : { kind: 'refused', error }
  } catch {
    return { kind: 'unreachable' }
  }
}

// A page can disappear between receiving an outcome and settling its durable marker.
export async function inspectMobileMcpAppCall(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined
) {
  const response = await viewToolCall.request(
    source.client,
    { ...mobileMcpAppRow(source, itemId, viewId), inspectOutcome: true },
    { timeoutMs: 5000, budgetSpansConnect: true }
  )
  // Only a completed inspection or a legacy host without this parameter permits local clearance.
  if (!response.ok && response.error.code === 'invalid_argument') {
    return null
  }
  const reply = viewToolCall.interpret(response)
  if (reply?.ok) {
    return null
  }
  return reply?.unknownOutcome && reply.receipt
    ? { receipt: reply.receipt, tool: reply.previousTool, attemptId: reply.attemptId }
    : undefined
}

// A lost acknowledgement can leave a warning on the host. Never replay the tool to clear it.
export async function acknowledgeMobileMcpAppCall(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined,
  acknowledge: string
) {
  try {
    const response = await viewToolCall.request(
      source.client,
      { ...mobileMcpAppRow(source, itemId, viewId), acknowledge },
      { timeoutMs: 5000, budgetSpansConnect: true }
    )
    const reply = viewToolCall.interpret(response)
    return reply && !reply.ok && reply.unknownOutcome && reply.receipt
      ? { receipt: reply.receipt, tool: reply.previousTool }
      : reply?.ok === true
  } catch {
    return false
  }
}

export async function callMobileNativeChatMcpAppViewTool(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  attemptId?: string
): Promise<MobileNativeChatMcpAppViewCall> {
  try {
    if (source.client.getState() !== 'connected') {
      return { ok: false, code: 'failed' }
    }
    const response = await viewToolCall.request(
      source.client,
      {
        ...mobileMcpAppRow(source, itemId, viewId),
        name,
        arguments: args,
        ...(attemptId && attemptHosts.has(source.client) && { attemptId })
      },
      {
        timeoutMs: CALL_TIMEOUT_MS,
        budgetSpansConnect: true,
        failWhenDisconnected: true,
        // Once sent, keep waiting for the receipt even if the app stops listening.
        beforeSend: () => signal.throwIfAborted()
      }
    )
    const reply = viewToolCall.interpret(response)
    if (!reply) {
      // A committed tool can lose its result to the reply limit or an expired staged part.
      const refused =
        !response.ok && isMobileMethodUnavailableError(response.error.code, response.error.message)
      return { ok: false, code: refused ? 'failed' : 'unknown' }
    }
    if (!reply.ok && reply.unknownOutcome) {
      return {
        ok: false,
        code: 'unknown',
        receipt: reply.receipt,
        previousTool: reply.previousTool
      }
    }
    if (!reply.ok && reply.confirm) {
      return { ok: false, code: 'desktop-required' }
    }
    return reply.ok
      ? { ok: true, result: reply.value, receipt: reply.receipt }
      : { ok: false, code: 'failed', message: reply.message }
  } catch (error) {
    return {
      ok: false,
      code:
        isRpcDeliveryUnknown(error) ||
        isLogicalClientCutoverError(error) ||
        (error instanceof Error &&
          (('code' in error && error.code === 'reply-too-large') ||
            error.name === 'BridgeReplyUndeliverableError'))
          ? 'unknown'
          : 'failed'
    }
  }
}

export async function readMobileNativeChatMcpAppViewResource(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined,
  uri: string
): Promise<
  { ok: true; contents: unknown[] } | { ok: false; code: 'refused' | 'failed'; message?: string }
> {
  try {
    const response = await viewResourceRead.request(
      source.client,
      { ...mobileMcpAppRow(source, itemId, viewId), uri },
      { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
    )
    const reply = viewResourceRead.interpret(response)
    return reply?.ok
      ? { ok: true, contents: reply.value.contents }
      : { ok: false, code: 'failed', message: reply?.message }
  } catch {
    return { ok: false, code: 'failed' }
  }
}
