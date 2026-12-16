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

/** Require delivered mail for this dispatch and no work since. Stall reminders leave the cutoff alone. */
export function lastReportWasSameFailure(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  kind: string,
  retry?: { sessionId: string; ids: string[] }
): boolean {
  const row = db.db
    .prepare(`SELECT payload, sequence FROM messages WHERE to_handle = ? AND from_handle = ?
    ${retry ? "AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.stalledSince') END IS NULL" : ''}
    ORDER BY sequence DESC LIMIT 1`)
    .get(dispatchReportMailbox(db, dispatch), from)
  const payload = parsePayload(typeof row?.payload === 'string' ? row.payload : null)
  const id = payload?.requestId
  const matches =
    !retry ||
    (payload?.sessionId === retry.sessionId && typeof id === 'string' && retry.ids.includes(id))
  if (!matches || payload?.failureKind !== kind || payload.dispatchId !== dispatch.id) {
    return false
  }
  let cutoff = row?.sequence
  if (payload.stalledSince !== undefined) {
    const generation = readWorkerPresence(db, dispatch.id)?.reportedGeneration
    cutoff =
      generation == null
        ? undefined
        : db.getMessageById(presenceReportId(dispatch.id, generation))?.sequence
  }
  const mail =
    'SELECT 1 FROM messages WHERE to_handle = ? AND sequence > ? AND from_handle != ? LIMIT 1'
  return (
    typeof cutoff === 'number' &&
    !db.db.prepare(mail).get(`dispatch:${dispatch.id}`, cutoff, BACKGROUND_WAKE_SENDER)
  )
}
