import { createHash } from 'node:crypto'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { structuredAgentSessionMessageSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { RestartContinuationSupersededError } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation'
import { isUsageLimitChatOpen } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import type { ChatRequestError } from './chat-worker-error-words'
import { stopReportId } from './worker-turn-stop-report'

// Keep ASCII in source bundles.
export const ANTIGRAVITY_NOT_FOUND_WARNING =
  '\u26a0 NOT_FOUND (code 404): Requested entity was not found.'

const AUTO_CONTINUE_CALLER = { callerKey: 'trusted-local:worker-auto-continue' } as const
const FALLBACK_EPOCH_MS = 1_700_000_000_000
const CONTINUE_BODY = {
  kind: 'message' as const,
  role: 'user' as const,
  blocks: [{ type: 'text' as const, text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
}

export type AntigravityNotFoundContinueOutcome =
  | 'continued'
  | 'already-continued-this-turn'
  | 'budget-spent'
  | 'superseded'
  | 'unavailable'
  | 'refused'

class FenceChangedError extends Error {}

export function isAntigravityNotFoundTurn(
  request: Pick<StructuredAgentSessionRequestFailure, 'agent' | 'kind' | 'outcome' | 'death'>,
  error: Pick<ChatRequestError, 'text' | 'detail' | 'kind'>
): boolean {
  return (
    request.agent === 'antigravity' &&
    request.kind === 'turn' &&
    request.outcome === 'failure' &&
    request.death === undefined &&
    error.kind === undefined &&
    error.detail === undefined &&
    error.text.trim() === ANTIGRAVITY_NOT_FOUND_WARNING
  )
}

export function autoContinueReportId(dispatchId: string): string {
  return stopReportId(dispatchId, 'antigravity-not-found-auto-continue')
}

export function autoContinueOperationId(
  dispatch: Pick<DispatchContextRow, 'id' | 'created_at'>
): string {
  const parsed = Date.parse(dispatch.created_at)
  const ts = Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : FALLBACK_EPOCH_MS
  const hash = createHash('sha256')
    .update(JSON.stringify(['antigravity-not-found-auto-continue', dispatch.id]))
    .digest('hex')
    .slice(0, 32)
  return `${String(ts).padStart(13, '0').slice(0, 13)}-${hash}`
}

export function readAutoContinuedRequestId(db: OrchestrationDb, dispatchId: string): string | null {
  const row = db.inbox.getMessageById(autoContinueReportId(dispatchId))
  if (!row) {
    return null
  }
  try {
    const parsed: unknown = row.payload ? JSON.parse(row.payload) : null
    if (parsed && typeof parsed === 'object' && 'requestId' in parsed) {
      return typeof parsed.requestId === 'string' ? parsed.requestId : ''
    }
    return ''
  } catch {
    return ''
  }
}

async function isUserStoppedForTurn(
  host: StructuredAgentSessionHost,
  request: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'id'>
): Promise<boolean> {
  const conversation = await host.conversation(request.sessionId).catch(() => null)
  if (!conversation) {
    return false
  }
  const [stop, turn] = await Promise.all([
    conversation.journal.queuedMessages.userStopInForce(),
    conversation.journal.reads.item(request.id)
  ])
  return (
    stop !== null &&
    (!turn ||
      stop.sequence > turn.sequence ||
      (turn.body.kind === 'turn' &&
        typeof turn.body.startedAt === 'number' &&
        stop.event.at >= turn.body.startedAt))
  )
}

type ContinueInput = {
  db: OrchestrationDb
  dispatch: Pick<DispatchContextRow, 'id' | 'created_at'>
  request: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'id'>
  isDispatchCurrent: () => boolean
  isDispatchOpen: () => boolean
  recordContinued: () => boolean
}

export async function runAntigravityNotFoundContinue(
  input: ContinueInput
): Promise<AntigravityNotFoundContinueOutcome> {
  const { db, dispatch, request } = input
  if (!input.isDispatchCurrent()) {
    return 'superseded'
  }
  const prior = readAutoContinuedRequestId(db, dispatch.id)
  if (prior === request.id) {
    return 'already-continued-this-turn'
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return prior !== null ? 'budget-spent' : 'unavailable'
  }
  if (!isUsageLimitChatOpen(host.deps.store, request.sessionId)) {
    return 'superseded'
  }
  if (prior !== null) {
    return (await isUserStoppedForTurn(host, request)) || !input.isDispatchCurrent()
      ? 'superseded'
      : 'budget-spent'
  }
  const record = host.deps.store.getRecord(request.sessionId)
  if (!record) {
    return 'superseded'
  }
  const expectedRuntimeFence = record.lease.runtimeFence
  const clientOperationId = autoContinueOperationId(dispatch)
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId: request.sessionId,
    clientOperationId,
    expectedRuntimeFence,
    body: CONTINUE_BODY,
    failedTurnContinuationOfTurnItemId: request.id
  })
  let cancelledAfterAdmit = false
  try {
    const result = await host.send(AUTO_CONTINUE_CALLER, {
      ...mutation,
      continuation: true,
      admitting: () => {
        if (!input.isDispatchCurrent()) {
          throw new RestartContinuationSupersededError()
        }
        const current = host.deps.store.getRecord(request.sessionId)
        if (!current || !isUsageLimitChatOpen(host.deps.store, request.sessionId)) {
          throw new RestartContinuationSupersededError()
        }
        if (current.lease.runtimeFence !== expectedRuntimeFence) {
          throw new FenceChangedError()
        }
      },
      // Re-check before wakeDelivery fires in case a context-only worker-stop committed mid-write.
      admitted: async () => {
        if (!input.isDispatchOpen()) {
          cancelledAfterAdmit = true
          await host.mutations.settleLateDispatch({
            sessionId: request.sessionId,
            clientMessageId: clientOperationId,
            state: 'rejected',
            unrun: true,
            ...agentSessionFailureWords(
              agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
              { surface: 'rejection' }
            )
          })
        }
      }
    })
    if (result.ok) {
      if (cancelledAfterAdmit) {
        return 'superseded'
      }
      if (
        input.isDispatchOpen() &&
        (!result.replayed || readAutoContinuedRequestId(db, dispatch.id) === null) &&
        !input.recordContinued() &&
        input.isDispatchOpen()
      ) {
        await new Promise((resolve) => setImmediate(resolve))
        if (input.isDispatchOpen() && readAutoContinuedRequestId(db, dispatch.id) === null) {
          input.recordContinued()
        }
      }
      return result.replayed ? 'already-continued-this-turn' : 'continued'
    }
    const reason = result.refusal.details?.reason
    if (reason === 'operationIdReused' || reason === 'messageIdReused') {
      return !input.isDispatchCurrent() ||
        !isUsageLimitChatOpen(host.deps.store, request.sessionId) ||
        (await isUserStoppedForTurn(host, request))
        ? 'superseded'
        : 'budget-spent'
    }
    return reason === 'continuationSuperseded' ? 'superseded' : 'refused'
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      return 'superseded'
    }
    if (error instanceof FenceChangedError && (await isUserStoppedForTurn(host, request))) {
      return 'superseded'
    }
    return 'refused'
  }
}
