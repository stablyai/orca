import { randomUUID } from 'node:crypto'
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendChatTarget,
  type AgentWaitResult,
  type AgentWaitVerdict as WaitVerdict
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { agentSendResultSchema } from '../../../shared/agent-conversations/agent-send-receipt-schema'
import type { RpcContext } from '../rpc/core'
import { requireInstalledStructuredHost } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  structuredSendEvidenceChanged,
  type StructuredSendObservationHost
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { createKeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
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
  request: { requestId: string; timeoutMs?: number; reply?: boolean }
): Promise<AgentWaitResult> {
  const { requestId } = request
  const timeoutMs = Math.min(request.timeoutMs ?? AGENT_WAIT_DEFAULT_MS, AGENT_WAIT_MAX_MS)
  const deadline = Date.now() + timeoutMs
  if (ctx.signal?.aborted) {
    return { requestId, status: 'unproven', reason: 'unread' }
  }
  const db = ctx.runtime.getExistingOrchestrationDbForReceipts()
  if (!db) {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  const callerFingerprint =
    ctx.authenticatedCallerFingerprint ?? db.getLocalMutationCallerFingerprint()
  if (!callerFingerprint) {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  const row = db.getMutationReceipt(callerFingerprint, requestId)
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
    return { requestId, status: 'refused', reason: 'send_refused', message: stored.data.message }
  }
  const { orcaSessionId, chat } = stored.data.receipt
  if (request.reply && stored.data.receipt.requestId !== requestId) {
    return { requestId, status: 'unproven', reason: 'receipt_mismatch' }
  }
  const host = await requireInstalledStructuredHost(ctx, chat.sessionId)
  if (ctx.signal?.aborted) {
    return { requestId, orcaSessionId, status: 'unproven', reason: 'unread' }
  }
  const verdict = await watchAgentSend(
    host,
    chat,
    agentSendCallerKey(callerFingerprint),
    Math.max(0, deadline - Date.now()),
    ctx.signal,
    request.reply
  )
  if (verdict.status === 'done' && verdict.reply) {
    // A /clear can leave the original journal readable under a different live conversation.
    const running = resolveLineageRunningSession(
      conversationRecordReader(host.deps.store),
      orcaSessionId
    )
    if (running.kind !== 'here' || running.sessionId !== chat.sessionId) {
      return { requestId, orcaSessionId, status: 'fenced', reason: 'session_replaced' }
    }
  }
  return { requestId, orcaSessionId, ...verdict }
}

/** Listens before the first read, so an end between a read and the wait still wakes it. Every
 *  exit releases both listeners and withdraws queued journal reads on disconnect or deadline. */
export async function watchAgentSend(
  host: AgentSendWaitHost,
  chat: AgentSendChatTarget,
  callerKey: string,
  timeoutMs: number,
  signal?: AbortSignal,
  reply = false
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
      const verdict = await readOrUnread(host, chat, reply, readController.signal)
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
  reply: boolean,
  signal?: AbortSignal
): Promise<WaitVerdict> {
  return readAgentSendVerdict(host, chat, true, signal, reply).catch((): WaitVerdict => ({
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
