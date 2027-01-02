import { randomUUID } from 'node:crypto'
import {
  AGENT_CONVERSATION_CHANGED_MESSAGE,
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendChatTarget,
  type AgentWaitResult,
  type AgentWaitVerdict as WaitVerdict
} from '#shared/agent-conversations/agent-conversation-contracts'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '#shared/concurrency/deadline-settle-notifier'
import { agentSendResultSchema } from '#shared/agent-conversations/agent-send-receipt-schema'
import type { RpcContext } from '../rpc/core'
import { requireInstalledStructuredHost } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  structuredSendEvidenceChanged,
  type StructuredSendObservationHost
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { createKeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'
import { agentSendCallerKey } from './agent-conversation-send'
import {
  admissionFence,
  readAgentSendVerdict,
  type AgentSendAdmissionStore
} from './agent-conversation-wait-verdict'

export { readAgentSendVerdict }

export type AgentSendWaitHost = StructuredSendObservationHost &
  Pick<
    StructuredAgentSessionHost,
    'subscribeTurnCompletions' | 'observeConversationPublications'
  > & {
    deps: {
      store: AgentSendAdmissionStore
    }
  }

const JOURNAL_WAKE = { flushMs: 300, maxWaitMs: 2_000 }

/** `orca agent wait`: whether the turn that took one `agent send` ended, judged from this host's
 *  stored receipt for this caller and the accepting chat's own journal, never a later one. */
export async function waitForAgentSend(
  ctx: RpcContext,
  request: { requestId: string; timeoutMs?: number }
): Promise<AgentWaitResult> {
  const { requestId } = request
  const timeoutMs = Math.min(request.timeoutMs ?? AGENT_WAIT_DEFAULT_MS, AGENT_WAIT_MAX_MS)
  const deadline = Date.now() + timeoutMs
  if (ctx.signal?.aborted) {
    return { requestId, status: 'unproven', reason: 'unread' }
  }
  const db = ctx.runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  if (!db) {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  const callerFingerprint =
    ctx.authenticatedCallerFingerprint ?? db.mutationReceipts.getLocalMutationCallerFingerprint()
  if (!callerFingerprint) {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  const row = db.mutationReceipts.getMutationReceipt(callerFingerprint, requestId)
  if (!row || row.method !== 'agent.send') {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  if (row.state !== 'completed') {
    return { requestId, status: 'unproven', reason: 'admission_unknown' }
  }
  const stored = agentSendResultSchema.safeParse(parseJson(row.receipt))
  if (!stored.success) {
    return { requestId, status: 'unproven', reason: 'receipt_unreadable' }
  }
  if (stored.data.status === 'refused') {
    const conversationChanged = stored.data.code === CODES.conversationChanged
    return {
      requestId,
      status: 'refused',
      reason: conversationChanged ? 'conversation_changed' : 'send_refused',
      message: conversationChanged ? AGENT_CONVERSATION_CHANGED_MESSAGE : stored.data.message
    }
  }
  const { orcaSessionId, chat } = stored.data.receipt
  const host = await installedHostWithin(ctx, chat.sessionId, deadline - Date.now())
  if (!host || ctx.signal?.aborted) {
    return { requestId, orcaSessionId, status: 'unproven', reason: 'unread' }
  }
  const verdict = await watchAgentSend(
    host,
    chat,
    agentSendCallerKey(callerFingerprint),
    Math.max(0, deadline - Date.now()),
    ctx.signal
  )
  return { requestId, orcaSessionId, ...verdict }
}

/** Null at the deadline or the caller's departure; the install is shared, so it carries on without this wait. */
async function installedHostWithin(
  ctx: RpcContext,
  sessionId: string,
  remainingMs: number
): Promise<StructuredAgentSessionHost | null> {
  const installed = requireInstalledStructuredHost(ctx, sessionId)
  try {
    const host = await beforeDeadline(
      waitForPromiseWithSignal(installed, ctx.signal),
      monotonicNow() + remainingMs
    )
    return host === DEADLINE_PASSED ? null : host
  } catch (error) {
    if (isAbortSignalReason(ctx.signal, error)) {
      return null
    }
    throw error
  }
}

/** Listens before the first read, so an end between a read and the wait still wakes it. Every
 *  exit releases both listeners and withdraws queued journal reads on disconnect or deadline. */
export async function watchAgentSend(
  host: AgentSendWaitHost,
  chat: AgentSendChatTarget,
  callerKey: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<WaitVerdict> {
  if (signal?.aborted) {
    return { status: 'unproven', reason: 'unread' }
  }
  const deadline = Date.now() + timeoutMs
  let changes = 0
  let ended = false
  let wake = (): void => {}
  const bump = (): void => {
    changes += 1
    wake()
  }
  const readController = new AbortController()
  const onCallerAbort = (): void => readController.abort()
  signal?.addEventListener('abort', onCallerAbort, { once: true })
  const deadlineTimer = setTimeout(() => readController.abort(), Math.max(0, timeoutMs))
  const stopCompletions = host.subscribeTurnCompletions({
    id: `agent-wait:${randomUUID()}`,
    sessionId: chat.sessionId,
    emit: (event) => {
      if (event.type === 'end') {
        ended = true
        bump()
      } else if (event.type === 'completion' && event.completion.sessionId === chat.sessionId) {
        bump()
      }
    }
  })
  const journalChanged = createKeyedTrailingEdgeCoalescer(bump, JOURNAL_WAKE)
  let seeded = false
  const stopJournal = host.observeConversationPublications(chat.sessionId, {
    next: (hint) => {
      if (hint.kind === 'end') {
        ended = true
        bump()
      } else if (seeded && structuredSendEvidenceChanged(hint, chat.epoch)) {
        journalChanged.schedule(chat.sessionId)
      }
      seeded = true
    },
    error: bump
  })
  try {
    const fenced = await admissionFence(host.deps.store, chat, callerKey, readController.signal)
    if (fenced) {
      return fenced
    }
    if (readController.signal.aborted) {
      return { status: 'unproven', reason: 'unread' }
    }
    let lastTimedOut: Extract<WaitVerdict, { status: 'timed_out' }> | null = null
    for (;;) {
      const before = changes
      const verdict = await readOrUnread(host, chat, true, readController.signal)
      if (signal?.aborted) {
        return lastTimedOut ?? verdict
      }
      if (verdict.status !== 'timed_out') {
        if (lastTimedOut && readController.signal.aborted && verdict.status === 'unproven') {
          return lastTimedOut
        }
        return verdict
      }
      lastTimedOut = verdict
      if (ended) {
        return { status: 'unproven', reason: 'host_stopped' }
      }
      if (
        !(await changed(
          () => changes !== before,
          deadline,
          signal,
          (next) => (wake = next)
        ))
      ) {
        return lastTimedOut
      }
    }
  } finally {
    clearTimeout(deadlineTimer)
    signal?.removeEventListener('abort', onCallerAbort)
    wake = () => {}
    journalChanged.dispose()
    stopJournal()
    stopCompletions()
  }
}

/** A journal that can't be read can't tell which turn was this send's. */
function readOrUnread(
  host: StructuredSendObservationHost,
  chat: AgentSendChatTarget,
  final: boolean,
  signal?: AbortSignal
): Promise<WaitVerdict> {
  return readAgentSendVerdict(host, chat, final, signal).catch((): WaitVerdict => ({
    status: 'unproven',
    reason: 'unread'
  }))
}

/** Resolves true on a change before the deadline, false at the deadline or abort. */
function changed(
  seen: () => boolean,
  deadline: number,
  signal: AbortSignal | undefined,
  onWake: (wake: () => void) => void
): Promise<boolean> {
  // The deadline and the caller's departure win over a journal that never stops changing.
  const remaining = deadline - Date.now()
  if (remaining <= 0 || signal?.aborted) {
    return Promise.resolve(false)
  }
  if (seen()) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const finish = (value: boolean): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      onWake(() => {})
      resolve(value)
    }
    const abort = (): void => finish(false)
    const timer = setTimeout(() => finish(false), remaining)
    signal?.addEventListener('abort', abort, { once: true })
    onWake(() => finish(true))
  })
}

function parseJson(value: string | null): unknown {
  if (!value) {
    return null
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
