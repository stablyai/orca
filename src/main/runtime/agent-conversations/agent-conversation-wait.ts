import { randomUUID } from 'node:crypto'
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendChatTarget,
  type AgentWaitResult,
  type AgentWaitVerdict as WaitVerdict
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { agentSendResultSchema } from '../../../shared/agent-conversations/agent-send-receipt-schema'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readAgentJournalTurnOutcome } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionSendTurn } from '../../../shared/structured-agent-session-send-turn'
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { RpcContext } from '../rpc/core'
import { requireInstalledStructuredHost } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  observeStructuredSend,
  type StructuredSendObservationHost
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { createKeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'

export type AgentSendWaitHost = StructuredSendObservationHost &
  Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions' | 'subscribe'> & {
    deps: {
      store: Pick<StructuredAgentSessionHost['deps']['store'], 'getRecord' | 'readCommandReceipt'>
    }
  }

/** Streaming changes the journal many times a second; the wait re-reads once it settles. */
const JOURNAL_WAKE = { flushMs: 300, maxWaitMs: 2_000 }

/** `orca agent wait`: whether the turn that took one `agent send` ended, judged from this host's
 *  stored receipt for this caller and the accepting chat's own journal, never a later one. */
export async function waitForAgentSend(
  ctx: RpcContext,
  request: { requestId: string; timeoutMs?: number }
): Promise<AgentWaitResult> {
  const { requestId } = request
  const callerFingerprint =
    ctx.authenticatedCallerFingerprint ??
    ctx.runtime.getOrchestrationDb().getOrCreateLocalMutationCallerFingerprint()
  const row = ctx.runtime.getOrchestrationDb().getMutationReceipt(callerFingerprint, requestId)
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
  const host = await requireInstalledStructuredHost(ctx, chat.sessionId)
  const verdict = await watchAgentSend(
    host,
    chat,
    Math.min(request.timeoutMs ?? AGENT_WAIT_DEFAULT_MS, AGENT_WAIT_MAX_MS),
    ctx.signal
  )
  return { requestId, orcaSessionId, ...verdict }
}

/** Subscribed before the first read, so an end between a read and the wait still wakes it. Every
 *  exit releases both listeners. */
export async function watchAgentSend(
  host: AgentSendWaitHost,
  chat: AgentSendChatTarget,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<WaitVerdict> {
  const deadline = Date.now() + timeoutMs
  let changes = 0
  let ended = false
  let wake = (): void => {}
  const bump = (): void => {
    changes += 1
    wake()
  }
  const stopCompletions = host.subscribeTurnCompletions({
    id: `agent-wait:${randomUUID()}`,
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
  let stopJournal = (): void => {}
  try {
    stopJournal = await host
      .subscribe({
        id: `agent-wait:${randomUUID()}`,
        sessionId: chat.sessionId,
        emit: (event) => {
          if (event.type === 'batch' || event.type === 'reset') {
            journalChanged.schedule(chat.sessionId)
          }
        }
      })
      .catch(() => () => {})
    const fenced = await admissionFence(host, chat)
    if (fenced) {
      return fenced
    }
    for (;;) {
      const before = changes
      // A journal that can't be read can't tell which turn was this send's.
      const verdict = await readAgentSendVerdict(host, chat).catch((): WaitVerdict => ({
        status: 'unproven',
        reason: 'unread'
      }))
      if (verdict.status !== 'timed_out') {
        return verdict
      }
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
        return verdict
      }
    }
  } finally {
    wake = () => {}
    journalChanged.dispose()
    stopJournal()
    stopCompletions()
  }
}

/** The receipt's chat must still hold the admission it recorded, in the context it entered. */
async function admissionFence(
  host: AgentSendWaitHost,
  chat: AgentSendChatTarget
): Promise<WaitVerdict | null> {
  if (!host.deps.store.getRecord(chat.sessionId)) {
    return { status: 'unproven', reason: 'session_gone' }
  }
  const admitted = await host.deps.store.readCommandReceipt({ kind: 'global' }, chat.operationId)
  if (admitted.verdict === 'absent') {
    return { status: 'unproven', reason: 'admission_missing' }
  }
  if (admitted.verdict === 'unreadable') {
    return { status: 'unproven', reason: 'admission_unreadable' }
  }
  return admitted.receipt.sessionId === chat.sessionId
    ? null
    : { status: 'fenced', reason: 'session_replaced' }
}

/** This send's own verdict now; `timed_out` while its card waits or its turn runs. */
export async function readAgentSendVerdict(
  host: StructuredSendObservationHost,
  chat: AgentSendChatTarget
): Promise<WaitVerdict> {
  const { sessionId, operationId, fingerprint } = chat
  const observed = await observeStructuredSend(
    host,
    { sessionId, clientMessageId: operationId },
    { throughAnchoredTurns: true, withoutToolOutput: true }
  )
  if (observed.journal.cursor.epoch !== chat.epoch) {
    return { status: 'fenced', reason: 'context_replaced' }
  }
  if (observed.card) {
    // Waiting, or returned after a failed send for the person to send again: not gone yet.
    return agentSessionSendBodyFingerprint(sessionId, observed.card.body) === fingerprint
      ? { status: 'timed_out', stage: 'queued' }
      : { status: 'unproven', reason: 'edited' }
  }
  const placed = structuredAgentSessionSendTurn(currentHandoff(observed.journal, operationId), {
    clientMessageId: operationId,
    fingerprint
  })
  switch (placed.kind) {
    case 'unsent':
      // Gone from a queue that could be read; an unreadable queue may still hold it.
      return observed.card === null
        ? { status: 'unproven', reason: 'removed' }
        : { status: 'timed_out', stage: 'queued' }
    case 'edited':
      return { status: 'unproven', reason: 'edited' }
    case 'pending':
      return { status: 'timed_out', stage: 'submitted' }
    case 'refused':
      return { status: 'refused', reason: 'rejected_before_turn' }
    case 'none':
      return { status: 'unproven', reason: 'unattributed' }
    case 'shared':
    case 'turn':
      break
  }
  const sent = placed.kind === 'turn' ? placed : placed.turn
  if (!sent) {
    // Answered in some turn no record names: its end is no proof for this send.
    return { status: 'unproven', reason: 'shared_unattributed' }
  }
  const outcome = readAgentJournalTurnOutcome(sent.turn)
  if (sent.turn.state === 'running' || outcome === 'success') {
    // A turn stopped on a question or permission for the person has not finished.
    const asking = await observed.asking(sent.itemId)
    if (sent.turn.state === 'running' || asking) {
      return {
        status: 'timed_out',
        stage: 'turn_running',
        ...(asking ? { blockedOn: asking } : {})
      }
    }
  }
  switch (outcome) {
    case 'success':
    case 'failure':
    case 'cancellation':
      return { status: 'done', turn: placed.kind === 'turn' ? 'own' : 'shared', outcome }
    case 'superseded':
      // Orca ended the record for a newer turn; that proves nothing about the agent's own end.
      return { status: 'unproven', reason: 'superseded' }
    case null:
      return {
        status: 'unproven',
        reason: sent.turn.state === 'completed' ? 'unread' : sent.turn.state
      }
  }
}

/** A direct send a restart recovered into a card shares the card's id: its card's current
 *  handoff, not the recovered original, is where it went. */
function currentHandoff(
  journal: AgentJournalSnapshot,
  operationId: string
): Pick<AgentJournalSnapshot, 'items' | 'submissions'> {
  const handedOff = journal.submissions.some(
    (entry) => entry.queuedMessageId === operationId && entry.clientMessageId !== operationId
  )
  return handedOff
    ? {
        items: journal.items,
        submissions: journal.submissions.filter((entry) => entry.clientMessageId !== operationId)
      }
    : journal
}

/** Resolves true on a change, false at the deadline or abort. */
function changed(
  seen: () => boolean,
  deadline: number,
  signal: AbortSignal | undefined,
  onWake: (wake: () => void) => void
): Promise<boolean> {
  if (seen()) {
    return Promise.resolve(true)
  }
  const remaining = deadline - Date.now()
  if (remaining <= 0 || signal?.aborted) {
    return Promise.resolve(false)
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
