// Why a chat's request failed, read once from its saved journal rows: worker escalations and bot senders say the same.

import { performance } from 'node:perf_hooks'
import type { JournalRequestFailureSnapshot } from '../../../../native-chat/agent-session-journal/request-failures/journal-sql-request-failure-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  readWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import { workerMailCutoff } from '../../db/messages/worker-mail-cutoff'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { BACKGROUND_WAKE_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import { presenceReportId } from './worker-turn-stop-report'
import { parsePayload } from './chat-worker-usage-limit-stall-report'
import { structuredAgentSessionStartFailure } from '../../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { chatRequestError, type ChatRequestError } from './chat-worker-error-words'
import type {
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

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
    return { error, submission: undefined, turnId: undefined, quotaStop: undefined }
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
    // A chat's status names a turn by this id, not by its item's.
    turnId: readAgentJournalTurn(snapshot.items.find(({ itemId }) => itemId === request.id)?.body)
      ?.turnId,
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

export type QuotaRetry = { sessionId: string; ids: string[] }

/** Require actual delivered mail and no intervening work. */
export function lastReportWasSameFailure(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  kind: string,
  retry?: QuotaRetry
): boolean {
  const mailbox = dispatchReportMailbox(db, dispatch)
  let cutoff: number | undefined
  if (retry) {
    const presence = readWorkerPresence(db, dispatch.id)
    const generation = presence?.reportedGeneration
    if (
      generation == null ||
      presence?.report ||
      presence?.presence === 'gone' ||
      presence?.presence === 'prompt'
    ) {
      return false
    }
    const report = db.inbox.getMessageById(presenceReportId(dispatch.id, generation))
    const payload = parsePayload(report?.payload ?? null)
    // The working edge replaces the rest fence. The journal proves the predecessor chain and
    // reportedGeneration still names the actual receipt, including through quiet retries.
    if (
      !report ||
      report.from_handle !== from ||
      report.to_handle !== mailbox ||
      payload?.failureKind !== kind ||
      payload.dispatchId !== dispatch.id ||
      payload.sessionId !== retry.sessionId ||
      typeof payload.requestId !== 'string' ||
      !retry.ids.includes(payload.requestId)
    ) {
      return false
    }
    const sent = workerMailCutoff(db, dispatch.id)
    if (sent?.id !== report.id || sent.sequence !== report.sequence) {
      return false
    }
    cutoff = report.sequence
  } else {
    const latest = db.db
      .prepare(`SELECT sequence, payload FROM messages
      WHERE to_handle = ? AND from_handle = ? ORDER BY sequence DESC LIMIT 1`)
      .get(mailbox, from)
    const payload = parsePayload(typeof latest?.payload === 'string' ? latest.payload : null)
    if (payload?.failureKind !== kind || payload.dispatchId !== dispatch.id) {
      return false
    }
    cutoff = typeof latest?.sequence === 'number' ? latest.sequence : undefined
  }
  return (
    cutoff !== undefined &&
    !db.db
      .prepare(`SELECT 1 FROM messages INDEXED BY idx_messages_to_handle_sequence
      WHERE to_handle = ? AND sequence > ? AND from_handle <> ? LIMIT 1`)
      .get(`dispatch:${dispatch.id}`, cutoff, BACKGROUND_WAKE_SENDER)
  )
}

export function remoteQuotaRetryDedupe(
  db: OrchestrationDb,
  dispatchId: string,
  from: string,
  retry: QuotaRetry | undefined
): ((presence: WorkerPresenceRow | null) => boolean) | undefined {
  if (!retry) {
    return undefined
  }
  return (presence) => {
    const generation = presence?.reportedGeneration
    if (
      generation == null ||
      presence?.report ||
      presence?.presence === 'gone' ||
      presence?.presence === 'prompt'
    ) {
      return false
    }
    const sent = workerMailCutoff(db, dispatchId)
    const quota = sent?.remoteQuota
    return (
      quota !== undefined &&
      sent?.id === presenceReportId(dispatchId, generation) &&
      quota.from === from &&
      quota.sessionId === retry.sessionId &&
      retry.ids.includes(quota.requestId)
    )
  }
}
