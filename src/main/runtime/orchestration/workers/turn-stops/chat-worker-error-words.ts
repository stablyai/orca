// Read saved journal failures, not notification events, so every host supplies the same display sentence and provider detail.

import { createHash } from 'node:crypto'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import type {
  AgentJournalSnapshot,
  AgentJournalStatusItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { quotedProviderDetail } from '#shared/agent-session/failures/agent-session-failure-quoted-detail'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { providerFrameReadableText } from '#shared/agent-session/requests/provider-frame-readable-text'
import { providerDetailLine } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { WorkerRequestError } from './worker-turn-stop-report'

export type ChatRequestError = {
  text: string
  /** The provider's own message, when it wrote one that differs from the sentence. */
  detail?: string
  /** The shared failure kind; absent on rows from hosts that predate typed failures. */
  kind?: string
  /** Minimum CLI version from `modelUnavailableUpdate`, when the error already carries update advice. */
  agentUpdate?: string
  /** Claude's gateway refused the model; `detail` is the gateway's own line. */
  gatewayModelRefusal?: true
}

/** Sender rejections already reach the sender; typing into a worker chat must not page its coordinator. */
const SENDER_OWN_REJECTION_KINDS: ReadonlySet<string> = new Set([
  'emptyMessage',
  'attachmentInvalid',
  'attachmentUnreadable',
  'commandUnavailable',
  'commandRefused',
  'queueFull'
])

export function isSenderOwnRejection(error: ChatRequestError | null): boolean {
  return error?.kind !== undefined && SENDER_OWN_REJECTION_KINDS.has(error.kind)
}

/** Null when rows are not yet written or an older host recorded no refusal reason. */
export function chatRequestError(
  snapshot: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  request: Pick<StructuredAgentSessionRequestFailure, 'kind' | 'id'>
): ChatRequestError | null {
  if (request.kind === 'refused-send') {
    const submission = snapshot.submissions.find(
      (entry) =>
        entry.dispatchState === 'rejected' &&
        agentJournalSubmissionKey(entry.clientMessageId) === request.id
    )
    return submission?.reason
      ? failureRequestError(submission.reason, readAgentSessionFailureFact(submission.rejection))
      : null
  }
  const items = snapshot.items
  const start = items.findIndex(
    (item) =>
      isRootAgentJournalItem(item) &&
      item.itemId === request.id &&
      readAgentJournalTurn(item.body) !== null
  )
  if (start === -1) {
    return null
  }
  const turnItemId = items[start]?.itemId
  // Explicit scope survives a later turn; only unscoped legacy rows need its timeline span.
  const next = items.findIndex(
    (item, index) =>
      index > start && isRootAgentJournalItem(item) && readAgentJournalTurn(item.body) !== null
  )
  // A typed failure row, or a provider's own error frame, which carries the agent's sentence only.
  const row = items.findLast(
    (item, index) =>
      isRootAgentJournalItem(item) &&
      item.body.kind === 'status' &&
      (item.body.failure
        ? item.body.failure.kind !== 'providerRetrying'
        : item.body.tone === 'error') &&
      (item.turnScope
        ? item.turnScope.kind === 'turn' && item.turnScope.turnItemId === turnItemId
        : index > start && (next === -1 || index < next))
  )
  const rejection = snapshot.submissions.findLast(
    (entry) =>
      entry.dispatchState === 'rejected' &&
      entry.answeredInTurn?.turnItemId === turnItemId &&
      entry.answeredInTurn.via === 'start' &&
      entry.reason &&
      !isSenderOwnRejection(
        failureRequestError(entry.reason, readAgentSessionFailureFact(entry.rejection))
      )
  )
  const related = rejection?.reason
    ? failureRequestError(rejection.reason, readAgentSessionFailureFact(rejection.rejection))
    : null
  const error =
    row?.body.kind === 'status' && row.body.text ? statusRowRequestError(row.body) : related
  const agentUpdate = error?.agentUpdate ?? related?.agentUpdate
  if (error && related && !error.detail && related.text !== error.text) {
    return {
      ...error,
      detail: related.detail ?? related.text,
      ...(agentUpdate ? { agentUpdate } : {})
    }
  }
  return error && agentUpdate && !error.agentUpdate ? { ...error, agentUpdate } : error
}

function statusRowRequestError(body: AgentJournalStatusItem): ChatRequestError {
  const fact = readAgentSessionFailureFact(body.failure)
  const error = failureRequestError(body.text, fact)
  // Claude's own `model_not_found` keeps no frame; Codex keeps one for every failure.
  if (
    fact?.kind !== 'modelUnavailable' ||
    !fact.modelConfirmedGone ||
    body.providerFrame?.provider !== 'claude'
  ) {
    return error
  }
  const detail = providerDetailLine(providerFrameReadableText(body.providerFrame) ?? '')
  return { ...error, ...(detail ? { detail } : {}), gatewayModelRefusal: true }
}

/** Adds the gateway's line, which can name the models it accepts, to a model refusal's sentence. */
export function withGatewayRefusalDetail(text: string, error: ChatRequestError | null): string {
  return error?.gatewayModelRefusal && error.detail
    ? `${text} Details from the agent: ${error.detail}`
    : text
}

/** A failure's sentence with the provider's own words beside it, unless the sentence quotes them. */
export function failureRequestError(
  text: string,
  fact: ReturnType<typeof readAgentSessionFailureFact>
): ChatRequestError {
  const detail = fact?.detail?.text
  return {
    text,
    ...(detail && !text.includes(quotedProviderDetail(detail)) ? { detail } : {}),
    ...(fact ? { kind: fact.kind } : {}),
    ...(fact?.agentUpdate ? { agentUpdate: fact.agentUpdate } : {})
  }
}

export function buildChatWorkerRequestError(
  request: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'agent' | 'outcome' | 'id'>,
  error: ChatRequestError,
  limit: WorkerRequestError['usageLimit'] | null
): WorkerRequestError {
  const { text, detail, kind, agentUpdate, gatewayModelRefusal } = error
  return {
    text,
    ...(detail ? { detail } : {}),
    ...(kind ? { kind } : {}),
    ...(agentUpdate ? { agentUpdate } : {}),
    ...(gatewayModelRefusal ? { gatewayModelRefusal } : {}),
    ...(limit ? { usageLimit: limit } : {}),
    facts: {
      sessionId: request.sessionId,
      agent: request.agent,
      turnOutcome: request.outcome,
      requestId: request.id,
      ...(kind ? { failureKind: kind } : {}),
      error: text,
      ...(detail ? { detail } : {}),
      ...(limit?.resetsAt !== undefined
        ? { resetsAt: new Date(limit.resetsAt).toISOString() }
        : {}),
      ...(limit?.continuesAt !== undefined
        ? { continuesAt: new Date(limit.continuesAt).toISOString() }
        : {}),
      ...(limit?.continues ? { orcaContinues: true } : {})
    }
  }
}

export function chatWorkerErrorEscalationId(
  dispatchId: string,
  request: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'kind' | 'id'>
): string {
  return `msg_chaterr_${createHash('sha256')
    .update(JSON.stringify([dispatchId, request.sessionId, request.kind, request.id]))
    .digest('hex')
    .slice(0, 24)}`
}

/** CLI update guidance for async `modelUnavailable` failures when the error sentence doesn't already include one. */
export function modelUnavailableCliWarningLines(error: WorkerRequestError): string[] {
  if (
    error.kind !== 'modelUnavailable' ||
    error.agentUpdate ||
    error.gatewayModelRefusal ||
    error.text.includes(' or later to keep it after a restart')
  ) {
    return []
  }
  const agent =
    typeof error.facts.agent === 'string' && error.facts.agent.trim()
      ? error.facts.agent
      : undefined
  const agentName = agent
    ? toSafeDisplayLine(stripAnsiEscapeSequences(tuiAgentDisplayName(agent) ?? agent)) || undefined
    : undefined
  return [
    agentName
      ? `Warning: The user may need to update their ${agentName} CLI to use this model.`
      : 'Warning: The user may need to update their CLI to use this model.'
  ]
}

export function stopWarningLines(warning: string | undefined): string[] {
  const safe = warning ? toSafeDisplayLine(stripAnsiEscapeSequences(warning)) : ''
  return safe ? [`Warning: ${safe}`] : []
}

// A start that fails again with nothing new sent is the same news, however often the mailbox retries it.
export const REPEATABLE_START_FAILURES: ReadonlySet<string> = new Set([
  'providerStartFailed',
  'startFailed',
  'restartFailed',
  'antigravityAuthUnreachable'
])
