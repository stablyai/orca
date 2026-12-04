import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import {
  claudeDispatchContentKey,
  claudeDispatchInvokesSlashCommand,
  claudeDispatchRejection
} from '../structured/dispatch/claude-structured-dispatch-content'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { ClaudeLateDispatchSettlement } from '../structured/turns/claude-replay-turn-resolution'
import { retireWaiter } from '../structured/dispatch/claude-structured-dispatch-waiters'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import { keptClaudeAgentRelay } from './claude-kept-agent-connection'

const MAX_REARMED_RETIRED_WAITERS = 64
const MAX_KEPT_REPLAY_UUID_OVERFLOW = 512
const keptReplayUuids = new WeakMap<ClaudeSession, Map<string, string>>()

function keptReplayContent(body: AgentJournalMessageItem | null): {
  content: readonly unknown[] | null
  hasImages: boolean
} {
  if (!body || body.role !== 'user') {
    return { content: null, hasImages: false }
  }
  const texts: string[] = []
  let hasImages = false
  for (const block of body.blocks) {
    if (block.type === 'text' && block.text.length > 0) {
      texts.push(block.text)
    } else if (block.type === 'image-ref') {
      hasImages = true
    }
  }
  return {
    content: texts.length > 0 ? [{ type: 'text', text: texts.join('\n') }] : null,
    hasImages
  }
}

function recordKeptReplayUuid(
  session: ClaudeSession,
  sentUuid: string,
  clientMessageId: string
): void {
  let map = keptReplayUuids.get(session)
  if (!map) {
    map = new Map()
    keptReplayUuids.set(session, map)
  }
  if (!map.has(sentUuid) && map.size < MAX_KEPT_REPLAY_UUID_OVERFLOW) {
    map.set(sentUuid, clientMessageId)
  }
}

/** Match and settle an overflow pre-open submission by exact `sentUuid` without expanding retired waiters. */
export function settleKeptClaudeOverflow(
  session: ClaudeSession,
  sentUuid: string,
  outcome: { settledUuid: string } | { cancelled: true },
  onSettledLate?: ClaudeLateDispatchSettlement
): boolean {
  const map = keptReplayUuids.get(session)
  const clientMessageId = map?.get(sentUuid)
  if (clientMessageId === undefined) {
    return false
  }
  map?.delete(sentUuid)
  onSettledLate?.(
    'cancelled' in outcome
      ? {
          clientMessageId,
          state: 'rejected',
          unrun: true,
          ...claudeDispatchRejection(agentSessionFailureFact('cancelled'))
        }
      : {
          clientMessageId,
          providerIdentity: {
            provider: 'claude',
            sessionId: session.providerSessionId,
            uuid: outcome.settledUuid
          }
        }
  )
  return true
}

/** Seed one pre-open handed-over submission into `retiredDispatchWaiters` without polluting `claudeHeldSends`. */
export function rearmKeptClaudeSubmission(
  sessionId: string,
  session: ClaudeSession,
  submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'submittedAt'>,
  content: readonly unknown[] | null,
  hasImages = false
): void {
  const sentUuid = claudePromptUuidForSubmission(
    sessionId,
    agentJournalSubmissionKey(submission.clientMessageId)
  )
  const armed =
    session.dispatchWaiters.some((waiter) => waiter.sentUuid === sentUuid) ||
    session.retiredDispatchWaiters.some((waiter) => waiter.sentUuid === sentUuid) ||
    keptReplayUuids.get(session)?.has(sentUuid) === true
  if (armed) {
    return
  }
  retireWaiter(session, {
    resolve: () => {},
    acceptsResult: content ? claudeDispatchInvokesSlashCommand(content) : false,
    clientMessageId: submission.clientMessageId,
    sentUuid,
    dispatchSequence: 0,
    requestedAt: submission.submittedAt ?? null,
    replayContentKey: !hasImages && content ? claudeDispatchContentKey(content) : ''
  })
}

/** Re-arm pre-open handed-over unsettled submissions before releasing a reattached kept agent's replay. */
export async function rearmKeptClaudeSubmissions(
  sessionId: string,
  session: ClaudeSession,
  reads:
    | Pick<StructuredAgentSessionHistoryJournal['reads'], 'input' | 'submissionBody'>
    | undefined,
  options?: { signal?: AbortSignal; isCurrent?: () => boolean }
): Promise<void> {
  const signal = options?.signal
  const cancelled = (): boolean =>
    signal?.aborted === true ||
    session.connection?.closed === true ||
    options?.isCurrent?.() === false
  if (!reads || cancelled()) {
    return
  }
  const { submissions } = await waitForPromiseWithSignal(
    reads.input({ kind: 'entered-submissions' }),
    signal
  )
  if (cancelled()) {
    return
  }
  const armedUuids = new Set<string>([
    ...session.dispatchWaiters.map((w) => w.sentUuid),
    ...session.retiredDispatchWaiters.map((w) => w.sentUuid),
    ...(keptReplayUuids.get(session)?.keys() ?? [])
  ])
  const unrecovered: { entry: AgentJournalSubmission; sentUuid: string }[] = []
  const recovered: { entry: AgentJournalSubmission; sentUuid: string }[] = []
  for (const entry of submissions) {
    if (
      isQueuedAgentJournalSubmission(entry) ||
      (entry.dispatchState !== 'pending' && entry.dispatchState !== 'unknown')
    ) {
      continue
    }
    const sentUuid = claudePromptUuidForSubmission(
      sessionId,
      agentJournalSubmissionKey(entry.clientMessageId)
    )
    if (armedUuids.has(sentUuid)) {
      continue
    }
    armedUuids.add(sentUuid)
    if (entry.dispatchState === 'pending' || entry.recovered !== true) {
      unrecovered.push({ entry, sentUuid })
    } else {
      recovered.push({ entry, sentUuid })
    }
  }
  // Newest sends first so the active kept turn keeps full waiter/lifecycle slots under high counts.
  const ordered = [...unrecovered.toReversed(), ...recovered.toReversed()]
  const waiterBudget = Math.max(
    0,
    MAX_REARMED_RETIRED_WAITERS - session.retiredDispatchWaiters.length
  )
  for (const { entry } of ordered.slice(0, waiterBudget)) {
    if (cancelled()) {
      return
    }
    let body: AgentJournalMessageItem | null = null
    try {
      body = await waitForPromiseWithSignal(reads.submissionBody(entry.clientMessageId), signal)
    } catch (error) {
      if (cancelled() || isClosedJournalReadError(error)) {
        return
      }
    }
    if (cancelled()) {
      return
    }
    const { content, hasImages } = keptReplayContent(body)
    rearmKeptClaudeSubmission(sessionId, session, entry, content, hasImages)
  }
  if (cancelled()) {
    return
  }
  const overflow = ordered.slice(waiterBudget)
  if (overflow.length > 0) {
    // Overflow entries lack content keys outside retiredDispatchWaiters; disable legacy content/queue fallbacks.
    session.replayContentFallbackBlocked = true
    for (const { entry, sentUuid } of overflow) {
      recordKeptReplayUuid(session, sentUuid, entry.clientMessageId)
    }
  }
}

function isClosedJournalReadError(error: unknown): boolean {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'journal_closed'
  ) {
    return true
  }
  return error instanceof Error && /journal SQL reader.*closed/i.test(error.message)
}

export const awaitKeptClaudeReplaySettled =
  (sessions: ReadonlyMap<string, ClaudeSession>) =>
  async (sessionId: string, signal?: AbortSignal): Promise<void> => {
    const session = sessions.get(sessionId)
    if (session && !session.connection.closed) {
      await keptClaudeAgentRelay(session.connection)?.replaySettled?.(signal)
    }
  }
