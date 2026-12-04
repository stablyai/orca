import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '../../../shared/agent-session/requests/agent-session-queued-submission'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { ClaudeSession } from '../structured/claude-structured-session-state'
import {
  claudeDispatchContentKey,
  claudeDispatchInvokesSlashCommand,
  claudeDispatchMessageContent
} from '../structured/dispatch/claude-structured-dispatch-content'
import { retireWaiter } from '../structured/dispatch/claude-structured-dispatch-waiters'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import { keptClaudeAgentRelay } from './claude-kept-agent-connection'

/** Seed one pre-open handed-over submission into `retiredDispatchWaiters` without polluting `claudeHeldSends`. */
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
  retireWaiter(session, {
    resolve: () => {},
    acceptsResult: content ? claudeDispatchInvokesSlashCommand(content) : false,
    clientMessageId: submission.clientMessageId,
    sentUuid,
    dispatchSequence: 0,
    requestedAt: submission.submittedAt ?? null,
    replayContentKey: content ? claudeDispatchContentKey(content) : ''
  })
}

/** Re-arm pre-open handed-over recoverable submissions before releasing a reattached kept agent's replay. */
export async function rearmKeptClaudeSubmissions(
  sessionId: string,
  session: ClaudeSession,
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'input' | 'submissionBody'> | undefined
): Promise<void> {
  if (!reads) {
    return
  }
  const { submissions } = await reads.input({ kind: 'recoverable-submissions' })
  for (const entry of submissions) {
    const recoverable =
      entry.dispatchState === 'pending' ||
      (entry.dispatchState === 'unknown' && entry.recovered !== true)
    if (isQueuedAgentJournalSubmission(entry) || !recoverable) {
      continue
    }
    const body = await reads.submissionBody(entry.clientMessageId).catch(() => null)
    const content = body ? await claudeDispatchMessageContent(body).catch(() => null) : null
    rearmKeptClaudeSubmission(sessionId, session, entry, content)
  }
}

export const awaitKeptClaudeReplaySettled =
  (sessions: ReadonlyMap<string, ClaudeSession>) =>
  async (sessionId: string, signal?: AbortSignal): Promise<void> => {
    const session = sessions.get(sessionId)
    if (session && !session.connection.closed) {
      await keptClaudeAgentRelay(session.connection)?.replaySettled?.(signal)
    }
  }
