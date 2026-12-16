// Why a chat's request failed, read once from its saved journal rows: worker escalations and bot senders say the same.

import { performance } from 'node:perf_hooks'
import type { JournalRequestFailureSnapshot } from '../../../../native-chat/agent-session-journal/journal-sql-request-failure-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { presenceReportId } from './worker-turn-stop-report'
import { parsePayload } from './chat-worker-usage-limit-stall-report'
import { structuredAgentSessionStartFailure } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { tuiAgentDisplayName } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { chatRequestError, type ChatRequestError } from './chat-worker-error-words'
import type {
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'

/** Capture pending output before the first await. */
export async function readChatRequestFailure(request: StructuredAgentSessionRequestFailure) {
  const deadline = performance.now() + 2_000
  const pending = request.death ? undefined : request.capturePendingOutput?.()
  // Settlement publication and promise continuations precede the ordered error read.
  await new Promise((resolve) => setImmediate(resolve))
  const read = (): Promise<JournalRequestFailureSnapshot | null | undefined> => request.read()
  const early = pending?.() && request.turn ? await read().catch(() => undefined) : undefined
  const committed =
    early?.sessionId === request.sessionId && early.quotaStop && !request.turn?.superseded.aborted
  while (!committed && pending?.()) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(50, remaining)))
  }
  const snapshot = committed ? early : await read()
  if (snapshot?.sessionId !== request.sessionId) {
    const error = snapshot === undefined ? unrecordedChatRequestError(request) : null
    return { error, submission: undefined, quotaStop: undefined }
  }
  const recorded = chatRequestError(snapshot, request)
  const submission = refusedSubmission(snapshot, request)
  return {
    error:
      request.death &&
      (request.death.duringStartup ||
        !recorded ||
        (recorded.kind === 'providerExited' && !recorded.detail))
        ? unrecordedChatRequestError(request)
        : (recorded ?? { ...unrecordedChatRequestError(request), detail: undefined }),
    ...(submission ? { submission } : {}),
    quotaStop: snapshot.quotaStop
  }
}

function refusedSubmission(
  snapshot: Pick<AgentJournalSnapshot, 'submissions'>,
  request: Pick<StructuredAgentSessionRequestFailure, 'kind' | 'id'>
): AgentJournalSubmission | undefined {
  return request.kind === 'refused-send'
    ? snapshot.submissions.find(
        (entry) =>
          entry.dispatchState === 'rejected' &&
          agentJournalSubmissionKey(entry.clientMessageId) === request.id
      )
    : undefined
}

export function unrecordedChatRequestError(
  request: StructuredAgentSessionRequestFailure
): ChatRequestError {
  const agentName = tuiAgentDisplayName(request.agent) ?? 'The agent'
  const fact = request.death?.failure ?? agentSessionFailureFact('providerExited')
  const context = { agentName, ...request.death }
  const words = request.death?.duringStartup
    ? structuredAgentSessionStartFailure({ exit: fact }, context)
    : {
        reason: agentSessionFailureWords(fact, { ...context, surface: 'row' }).text,
        rejection: fact
      }
  return request.outcome === 'interruption'
    ? { text: words.reason, kind: words.rejection.kind, detail: fact.detail?.text }
    : { text: `${agentName} ended its turn with an error and recorded no message.` }
}

/** Require an actual report and a bounded check for work since it. */
export function lastReportWasSameFailure(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  kind: string,
  retry?: { sessionId: string; ids: string[] }
): boolean {
  const generation = readWorkerPresence(db, dispatch.id)?.reportedGeneration
  const report =
    generation == null ? undefined : db.getMessageById(presenceReportId(dispatch.id, generation))
  if (
    !report ||
    report.from_handle !== from ||
    report.to_handle !== dispatchReportMailbox(db, dispatch)
  ) {
    return false
  }
  const payload = parsePayload(report.payload)
  if (payload?.failureKind !== kind || payload.dispatchId !== dispatch.id) {
    return false
  }
  if (
    retry &&
    (payload.sessionId !== retry.sessionId ||
      typeof payload.requestId !== 'string' ||
      !retry.ids.includes(payload.requestId))
  ) {
    return false
  }
  const inbound = db.db
    .prepare(
      'SELECT from_handle FROM messages WHERE to_handle = ? AND sequence > ? ORDER BY sequence DESC LIMIT 16'
    )
    .all(`dispatch:${dispatch.id}`, report.sequence)
  if (inbound.length === 16 || inbound.some((row) => row.from_handle !== BACKGROUND_WAKE_SENDER)) {
    return false
  }
  // Seek on the worker's sends, including the cutoff's timestamp for same-tick replies.
  // A full window cannot prove there was no newer coordinator mail.
  const outbound = db.db
    .prepare(`SELECT sequence, to_handle, payload FROM messages
    INDEXED BY idx_messages_crew_from
    WHERE from_handle = ? AND type <> 'heartbeat' AND julianday(created_at) >= julianday(?)
    ORDER BY julianday(created_at), to_handle, sequence LIMIT 16`)
    .all(from, report.created_at)
  return (
    outbound.length < 16 &&
    !outbound.some(
      (row) =>
        Number(row.sequence) > report.sequence &&
        row.to_handle === report.to_handle &&
        parsePayload(typeof row.payload === 'string' ? row.payload : null)?.stalledSince ===
          undefined
    )
  )
}
