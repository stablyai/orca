import { randomUUID } from 'node:crypto'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  agentSessionSendSubmission,
  type AgentSessionMutationEnvelope,
  type AgentSessionMutationResult,
  type AgentSessionSendResult,
  type AgentSessionSubscribeEvent
} from '../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { dispatchWasWithdrawn } from '../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionStoredText
} from '../../shared/agent-session/requests/structured-agent-session-send-mutation'

export function subscribeChatAttachStream(args: {
  client: RuntimeClient
  params: unknown
  onEvent: (event: AgentSessionSubscribeEvent, runtimeId?: string) => void
  onError: (error: Error) => void
  onClose: () => void
  onIncompatible: (error: unknown) => void
}): Promise<{ unsubscribe: () => void }> {
  const routeErr = (err: Error): void =>
    isUnsupportedLocalStreamError(err) ? args.onIncompatible(err) : args.onError(err)
  return args.client
    .subscribe<AgentSessionSubscribeEvent>('agentSession.subscribe', args.params, {
      onResponse: (res) =>
        res.ok
          ? args.onEvent(res.result, res._meta?.runtimeId)
          : routeErr(new RuntimeRpcFailureError(res)),
      onError: routeErr,
      onClose: args.onClose
    })
    .catch((err: unknown) => {
      if (isUnsupportedLocalStreamError(err)) {
        args.onIncompatible(err)
        return { unsubscribe: () => {} }
      }
      throw err
    })
}

export function formatIncompatibleStreamMessage(isRemote: boolean, error: unknown): string {
  return isRemote
    ? error instanceof Error && error.message
      ? error.message
      : 'Update Orca on the paired host for live chat streaming.'
    : 'Update Orca on this host for live local chat streaming (or attach via a paired --environment).'
}

export function isUnsupportedLocalStreamError(error: unknown): boolean {
  return error instanceof RuntimeRpcFailureError
    ? error.code === 'method_not_found' || error.message.includes('requires a streaming transport')
    : error instanceof RuntimeClientError &&
        (error.code === 'incompatible_runtime' || error.code === 'method_not_found')
}

export const makeChatAttachEnvelope = (
  sessionId: string,
  method: string,
  fence: number,
  fields: Record<string, unknown>
): AgentSessionMutationEnvelope => ({
  sessionId,
  clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
  expectedRuntimeFence: fence,
  payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
})

export function isAmbiguousTransportError(error: unknown): boolean {
  if (error instanceof RuntimeRpcFailureError) {
    // Relayed WSL links synthesize remote_runtime_unavailable when the link drops after forwarding.
    return error.code === 'remote_runtime_unavailable' || error.code === 'runtime_timeout'
  }
  if (!(error instanceof RuntimeClientError)) {
    return false
  }
  const data = error.data
  if (data && typeof data === 'object' && 'requestSent' in data && data.requestSent === false) {
    return false
  }
  return (
    error.code === 'runtime_timeout' ||
    error.code === 'runtime_unavailable' ||
    error.code === 'remote_runtime_unavailable'
  )
}

export async function runChatAttachMutation<TValue = unknown>(args: {
  client: RuntimeClient
  rpcMethod: string
  payload: unknown
  onNotice: (message: string) => void
  prompt?: true
  uncertainHint?: true
}): Promise<{ ok: true; value: TValue } | { ok: false; uncertain: boolean }> {
  try {
    const res = await args.client.call<AgentSessionMutationResult<TValue>>(
      args.rpcMethod,
      args.payload
    )
    if (!res.result.ok) {
      const { code, message } = res.result.refusal
      const stale =
        args.prompt &&
        (code === 'agent_session_item_revision_stale' || code === 'agent_session_already_resolved')
      args.onNotice(
        stale
          ? 'Prompt was already resolved on another surface.'
          : message || `Request refused (${code}).`
      )
      return { ok: false, uncertain: false }
    }
    return { ok: true, value: res.result.value }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    const uncertain = isAmbiguousTransportError(error)
    args.onNotice(
      uncertain && args.uncertainHint
        ? `${msg} — delivery uncertain; check transcript above before resending.`
        : msg
    )
    return { ok: false, uncertain }
  }
}

type ChatMutationTarget = {
  client: RuntimeClient
  sessionId: string
  fence: number
  onNotice: (message: string) => void
}

/** Sends a user message; returns whether the composer draft should be restored (definite failure only). */
export async function dispatchChatAttachSend(
  args: ChatMutationTarget & {
    text: string
    now: boolean
    queueSupported: boolean
    seenSubmissions: Map<string, string>
  }
): Promise<{ ok: boolean; restoreDraft: boolean }> {
  const clientOperationId = createStructuredAgentSessionOperationId(randomUUID)
  const delivery = !args.now && args.queueSupported ? ('queue-if-active' as const) : undefined
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: structuredAgentSessionStoredText(args.text) }]
  }
  const res = await runChatAttachMutation<AgentSessionSendResult>({
    client: args.client,
    rpcMethod: 'agentSession.send',
    payload: structuredAgentSessionMessageSendMutation({
      sessionId: args.sessionId,
      clientOperationId,
      expectedRuntimeFence: args.fence,
      body,
      ...(delivery ? { delivery } : {})
    }),
    onNotice: args.onNotice,
    uncertainHint: true
  })
  if (!res.ok) {
    return { ok: false, restoreDraft: !res.uncertain }
  }
  const sub = agentSessionSendSubmission(res.value)
  if (sub && (sub.dispatchState === 'rejected' || sub.dispatchState === 'unknown')) {
    args.seenSubmissions.set(sub.clientMessageId, sub.dispatchState)
    if (sub.dispatchState === 'rejected' && sub.keptAsQueuedMessageId) {
      args.onNotice('Message held in queue after send failure (inspect or resend in Orca).')
      return { ok: true, restoreDraft: false }
    }
    const msg = submissionFailureNotice(sub)
    if (msg) {
      args.onNotice(msg)
    }
    const restoreDraft = sub.dispatchState === 'rejected' && !dispatchWasWithdrawn(sub)
    return { ok: sub.dispatchState !== 'rejected', restoreDraft }
  }
  if ('queued' in res.value && res.value.queued.state === 'waiting') {
    args.onNotice('Message queued behind active turn (use /now <msg> to steer immediately).')
  }
  return { ok: true, restoreDraft: false }
}

export async function cancelChatAttachTurn(
  args: ChatMutationTarget & { turnId?: string }
): Promise<{ ok: true; cancelled: boolean } | { ok: false }> {
  const fields = args.turnId ? { turnId: args.turnId } : {}
  const res = await runChatAttachMutation<{ cancelled: boolean }>({
    client: args.client,
    rpcMethod: 'agentSession.cancel',
    payload: {
      envelope: makeChatAttachEnvelope(args.sessionId, 'agentSession.cancel', args.fence, fields),
      ...fields
    },
    onNotice: args.onNotice
  })
  return res.ok ? { ok: true, cancelled: res.value.cancelled } : { ok: false }
}

export async function respondChatAttachPrompt(
  args: ChatMutationTarget & {
    itemId: string
    revision: number
    kind: 'approval' | 'question'
    fields: Record<string, unknown>
  }
): Promise<void> {
  const payload = { itemId: args.itemId, expectedRevision: args.revision, ...args.fields }
  const method = `agentSession.respondTo:${args.kind}`
  await runChatAttachMutation({
    client: args.client,
    rpcMethod: `agentSession.respondTo${args.kind === 'approval' ? 'Approval' : 'Question'}`,
    payload: {
      envelope: makeChatAttachEnvelope(args.sessionId, method, args.fence, payload),
      ...payload
    },
    onNotice: args.onNotice,
    prompt: true
  })
}

export function submissionFailureNotice(sub: AgentJournalSubmission): string | null {
  if (sub.dispatchState === 'rejected') {
    return dispatchWasWithdrawn(sub) || sub.keptAsQueuedMessageId
      ? null
      : sub.reason
        ? `Message rejected: ${sub.reason}`
        : 'Message was rejected by the agent.'
  }
  return sub.dispatchState === 'unknown'
    ? 'Message delivery unconfirmed — inspect transcript before retrying.'
    : null
}

export function reconcileSubmissionNotices(args: {
  submissions: readonly AgentJournalSubmission[]
  seen: Map<string, string>
  isReset: boolean
  onNotice: (message: string) => void
}): void {
  for (const sub of args.submissions) {
    const prev = args.seen.get(sub.clientMessageId)
    args.seen.set(sub.clientMessageId, sub.dispatchState)
    const msg = !args.isReset && prev !== sub.dispatchState ? submissionFailureNotice(sub) : null
    if (msg) {
      args.onNotice(msg)
    }
  }
}
