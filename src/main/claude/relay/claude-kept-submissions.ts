import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import { claudeDispatchInvokesSlashCommand } from '../structured/dispatch/claude-structured-dispatch-content'
import {
  MAX_RETIRED_DISPATCH_WAITERS,
  retireWaiter
} from '../structured/dispatch/claude-structured-dispatch-waiters'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import { keptClaudeAgentRelay } from './claude-kept-agent-connection'

function keptReplayContent(body: AgentJournalMessageItem | null): readonly unknown[] | null {
  if (!body || body.role !== 'user') {
    return null
  }
  const texts: string[] = []
  for (const block of body.blocks) {
    if (block.type === 'text' && block.text.length > 0) {
      texts.push(block.text)
    }
  }
  return texts.length > 0 ? [{ type: 'text', text: texts.join('\n') }] : null
}

/** Seed one pre-open handed-over submission into `retiredDispatchWaiters` for exact-UUID correlation only. */
export function rearmKeptClaudeSubmission(
  sessionId: string,
  session: ClaudeSession,
  submission: Pick<AgentJournalSubmission, 'clientMessageId' | 'submittedAt'>,
  content: readonly unknown[] | null
): void {
  const sentUuid = claudePromptUuidForSubmission(
    sessionId,
    agentJournalSubmissionKey(submission.clientMessageId)
  )
  const armed =
    session.dispatchWaiters.some((waiter) => waiter.sentUuid === sentUuid) ||
    session.retiredDispatchWaiters.some((waiter) => waiter.sentUuid === sentUuid)
  if (armed) {
    return
  }
  // Pre-open sends must never match another already-accepted send's replayed echo by text content.
  session.replayContentFallbackBlocked = true
  retireWaiter(session, {
    resolve: () => {},
    acceptsResult: content ? claudeDispatchInvokesSlashCommand(content) : false,
    clientMessageId: submission.clientMessageId,
    sentUuid,
    dispatchSequence: 0,
    requestedAt: submission.submittedAt ?? null,
    replayContentKey: ''
  })
}

/** Re-arm pre-open handed-over recoverable submissions before releasing a reattached kept agent's replay. */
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
  const waiterBudget = Math.max(
    0,
    MAX_RETIRED_DISPATCH_WAITERS - session.retiredDispatchWaiters.length
  )
  if (waiterBudget <= 0) {
    return
  }
  let submissions: AgentJournalSubmission[]
  try {
    ;({ submissions } = await waitForPromiseWithSignal(
      reads.input({ kind: 'recoverable-submissions', limit: waiterBudget }, { signal }),
      signal
    ))
  } catch (error) {
    if (cancelled() || isClosedJournalReadError(error)) {
      return
    }
    throw error
  }
  if (cancelled()) {
    return
  }
  const armedUuids = new Set<string>([
    ...session.dispatchWaiters.map((w) => w.sentUuid),
    ...session.retiredDispatchWaiters.map((w) => w.sentUuid)
  ])
  const eligible: AgentJournalSubmission[] = []
  for (let i = submissions.length - 1; i >= 0 && eligible.length < waiterBudget; i--) {
    const entry = submissions[i]!
    if (
      isQueuedAgentJournalSubmission(entry) ||
      (entry.dispatchState !== 'pending' &&
        !(entry.dispatchState === 'unknown' && entry.recovered !== true))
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
    eligible.push(entry)
  }
  // Push oldest-of-budget first so newest sends sit at the tail and are evicted last by FIFO retirement.
  for (const entry of eligible.toReversed()) {
    if (cancelled()) {
      return
    }
    let body: AgentJournalMessageItem | null = null
    try {
      body = await waitForPromiseWithSignal(
        reads.submissionBody(entry.clientMessageId, { signal }),
        signal
      )
    } catch (error) {
      if (cancelled() || isClosedJournalReadError(error)) {
        return
      }
    }
    if (cancelled()) {
      return
    }
    rearmKeptClaudeSubmission(sessionId, session, entry, keptReplayContent(body))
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
