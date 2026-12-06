// A view is read from the host that runs its chat; the document never changes for a call, so it is
// kept here and later reads ask only for the call's input and result.

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionCallMcpAppViewToolResult,
  AgentSessionMcpAppView,
  AgentSessionMcpAppViewCallError,
  AgentSessionMcpAppViewReadError,
  AgentSessionReadMcpAppViewResourceResult,
  AgentSessionReadMcpAppViewResult
} from '../../../../../shared/mcp-apps/mcp-app-view-record'

export type NativeChatMcpAppViewIdentity = {
  target: RuntimeClientTarget
  sessionId: string
  callId: string
}

/** `unavailable`: the host could not answer (contact lost, older host); never a verdict on the view. */
export type NativeChatMcpAppViewFailure = AgentSessionMcpAppViewReadError | 'unavailable'

export type NativeChatMcpAppViewRead =
  | { ok: true; view: AgentSessionMcpAppView }
  | { ok: false; reason: NativeChatMcpAppViewFailure }

// The first read goes through the agent to the MCP server.
const READ_TIMEOUT_MS = 30_000
// A view's tool call may wait for the person to answer a permission ask on the host.
const CALL_TIMEOUT_MS = 10 * 60_000 + 15_000
const MAX_KEPT_DOCUMENTS = 12
const MAX_KEPT_CHARS = 16 * 1024 * 1024
const READ_ERRORS: readonly AgentSessionMcpAppViewReadError[] = [
  'session_not_found',
  'not_found',
  'not_running',
  'unsupported',
  'resource_unavailable',
  'too_large'
]
const UNAVAILABLE: NativeChatMcpAppViewRead = { ok: false, reason: 'unavailable' }
// The host did not answer the call at all; the card says the call failed.
const CALL_FAILED: AgentSessionMcpAppViewCallError = 'failed'

const documents = new Map<string, string>()
const inFlight = new Map<string, Promise<NativeChatMcpAppViewRead>>()

export function nativeChatMcpAppViewKey(identity: NativeChatMcpAppViewIdentity): string {
  const runtime =
    identity.target.kind === 'local' ? 'local' : `environment:${identity.target.environmentId}`
  return JSON.stringify([runtime, identity.sessionId, identity.callId])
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

function ask(
  identity: NativeChatMcpAppViewIdentity,
  extra: { htmlOffset?: number; withoutHtml?: boolean }
): Promise<AgentSessionReadMcpAppViewResult | null | undefined> {
  return callRuntimeRpc<AgentSessionReadMcpAppViewResult>(
    identity.target,
    'agentSession.readMcpAppView',
    { sessionId: identity.sessionId, callId: identity.callId, ...extra },
    { timeoutMs: READ_TIMEOUT_MS }
  )
}

function isView(value: unknown): value is AgentSessionMcpAppView {
  return (
    typeof value === 'object' &&
    value !== null &&
    'html' in value &&
    typeof value.html === 'string' &&
    'htmlLength' in value &&
    typeof value.htmlLength === 'number' &&
    'server' in value &&
    typeof value.server === 'string' &&
    'tool' in value &&
    typeof value.tool === 'string'
  )
}

/** The rest of a document too large for one reply; null when a page does not arrive. */
async function laterPages(
  identity: NativeChatMcpAppViewIdentity,
  first: AgentSessionMcpAppView
): Promise<string | null> {
  let html = first.html
  while (html.length < first.htmlLength) {
    const reply = await ask(identity, { htmlOffset: html.length })
    const page = reply?.ok && 'htmlPage' in reply ? reply.htmlPage : null
    if (typeof page !== 'string' || page.length === 0) {
      return null
    }
    html += page
  }
  return html
}

async function readOnce(
  key: string,
  identity: NativeChatMcpAppViewIdentity
): Promise<NativeChatMcpAppViewRead> {
  const kept = documents.get(key)
  const reply = await ask(identity, kept === undefined ? {} : { withoutHtml: true })
  if (!reply || typeof reply !== 'object') {
    return UNAVAILABLE
  }
  if (!reply.ok) {
    // Why: a newer host may name a refusal this build does not know; it still reads as "can't show".
    const known = READ_ERRORS.find((error) => error === reply.error)
    return known ? { ok: false, reason: known } : UNAVAILABLE
  }
  if (!('view' in reply) || !isView(reply.view)) {
    return UNAVAILABLE
  }
  const { view } = reply
  if (kept !== undefined) {
    if (kept.length === view.htmlLength) {
      keep(key, kept)
      return { ok: true, view: { ...view, html: kept } }
    }
    // The kept document is not the one the host holds: read it whole.
    documents.delete(key)
    return readOnce(key, identity)
  }
  const html = await laterPages(identity, view)
  if (html === null) {
    return UNAVAILABLE
  }
  keep(key, html)
  return { ok: true, view: { ...view, html } }
}

/**
 * Concurrent reads of one view share a request. `fresh`: the answer must be newer than this call
 * (the tool just ended), so a read already under way is waited for and then read again.
 */
export function readNativeChatMcpAppView(
  identity: NativeChatMcpAppViewIdentity,
  options: { fresh?: boolean } = {}
): Promise<NativeChatMcpAppViewRead> {
  const key = nativeChatMcpAppViewKey(identity)
  const pending = inFlight.get(key)
  if (pending && !options.fresh) {
    return pending
  }
  const read = (pending ? pending.then(() => readOnce(key, identity)) : readOnce(key, identity))
    .catch(() => UNAVAILABLE)
    .finally(() => {
      if (inFlight.get(key) === read) {
        inFlight.delete(key)
      }
    })
  inFlight.set(key, read)
  return read
}

export function hasKeptNativeChatMcpAppView(identity: NativeChatMcpAppViewIdentity): boolean {
  return documents.has(nativeChatMcpAppViewKey(identity))
}

export async function callNativeChatMcpAppViewTool(
  identity: NativeChatMcpAppViewIdentity,
  name: string,
  args: Record<string, unknown> | undefined
): Promise<AgentSessionCallMcpAppViewToolResult> {
  try {
    const reply = await callRuntimeRpc<AgentSessionCallMcpAppViewToolResult>(
      identity.target,
      'agentSession.callMcpAppViewTool',
      {
        sessionId: identity.sessionId,
        callId: identity.callId,
        name,
        ...(args ? { arguments: args } : {})
      },
      { timeoutMs: CALL_TIMEOUT_MS }
    )
    return reply && typeof reply === 'object' ? reply : { ok: false, error: CALL_FAILED }
  } catch (error) {
    return { ok: false, error: CALL_FAILED, message: error instanceof Error ? error.message : '' }
  }
}

export async function readNativeChatMcpAppViewResource(
  identity: NativeChatMcpAppViewIdentity,
  uri: string
): Promise<AgentSessionReadMcpAppViewResourceResult> {
  try {
    const reply = await callRuntimeRpc<AgentSessionReadMcpAppViewResourceResult>(
      identity.target,
      'agentSession.readMcpAppViewResource',
      { sessionId: identity.sessionId, callId: identity.callId, uri },
      { timeoutMs: READ_TIMEOUT_MS }
    )
    return reply && typeof reply === 'object' ? reply : { ok: false, error: CALL_FAILED }
  } catch (error) {
    return { ok: false, error: CALL_FAILED, message: error instanceof Error ? error.message : '' }
  }
}
