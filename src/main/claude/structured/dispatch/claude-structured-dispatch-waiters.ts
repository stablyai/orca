import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import type { ClaudeUnansweredSend } from '../../subagents/claude-subagent-journaled-identities'
import type { ClaudeDispatchWaiter, ClaudeStartedSend } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

export const MAX_RETIRED_DISPATCH_WAITERS = 64

// Never equals claudeDispatchContentKey (which starts with `v1:`), so seeded waiters match by UUID only.
const UNMATCHABLE_REPLAY_CONTENT_KEY = ''

/** Local commands such as `/goal` can output before their echo; bind them to the started send. */
export function claudeStartedUnechoedSend(session: ClaudeSession): ClaudeStartedSend | null {
  const waiter = session.dispatchWaiters.find(
    (candidate) => candidate.commandLifecycle === 'started' && candidate.clientMessageId !== null
  )
  return waiter?.clientMessageId
    ? {
        clientMessageId: waiter.clientMessageId,
        ...(waiter.requestedAt === null ? {} : { requestedAt: waiter.requestedAt })
      }
    : null
}

export function forgetRetiredWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.retiredDispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.retiredDispatchWaiters.splice(index, 1)
  }
}

/** Queued sends may wait a whole turn; only provider or process evidence settles delivery, never time. */
export function waitForReplay(
  session: ClaudeSession,
  acceptsResult: boolean,
  sentUuid: string,
  replayContentKey: string,
  clientMessageId: string | null,
  requestedAt: number | null
): { waiter: ClaudeDispatchWaiter; promise: Promise<string | null> } {
  let waiter!: ClaudeDispatchWaiter
  const promise = new Promise<string | null>((resolve) => {
    waiter = {
      acceptsResult,
      clientMessageId,
      sentUuid,
      dispatchSequence: session.dispatchSequence,
      requestedAt,
      openTurnIdAtSend: session.translator?.currentTurnId ?? null,
      replayContentKey,
      resolve
    }
    session.dispatchWaiters.push(waiter)
    session.noteHeldSendsMoved?.()
  })
  return { waiter, promise }
}

export function forgetWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.dispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.dispatchWaiters.splice(index, 1)
    session.noteHeldSendsMoved?.()
  }
}

export function retireWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  forgetWaiter(session, waiter)
  if (!waiter.retired) {
    waiter.retired = true
    session.retiredDispatchWaiters.push(waiter)
    if (session.retiredDispatchWaiters.length > MAX_RETIRED_DISPATCH_WAITERS) {
      session.replayContentFallbackBlocked = true
      session.retiredDispatchWaiters.splice(
        0,
        session.retiredDispatchWaiters.length - MAX_RETIRED_DISPATCH_WAITERS
      )
    }
  }
}

/** A kept agent still owes these: each opens or joins its turn by its echo, as it would have. */
export function holdKeptClaudeSends(session: ClaudeSession, pending: ReadonlySet<string>): void {
  if (pending.size === 0) {
    return
  }
  const kept = session.retiredDispatchWaiters.filter(
    ({ clientMessageId }) => clientMessageId !== null && pending.has(clientMessageId)
  )
  if (kept.length === 0) {
    return
  }
  for (const waiter of kept) {
    forgetRetiredWaiter(session, waiter)
    session.dispatchWaiters.push({
      ...waiter,
      retired: undefined,
      commandLifecycle: undefined,
      sentBeforeReopen: true
    })
  }
  session.noteHeldSendsMoved?.()
}

/** Rebuild lost retired waiters from journaled handed-over sends so post-restart echoes still settle. */
export function seedRetiredClaudeDispatchWaiters(
  session: ClaudeSession,
  sessionId: string,
  unansweredSends: readonly ClaudeUnansweredSend[] | undefined,
  truncated?: boolean
): void {
  if (truncated) {
    session.replayContentFallbackBlocked = true
  }
  if (!unansweredSends?.length) {
    return
  }
  const existing = new Set(session.retiredDispatchWaiters.map((waiter) => waiter.sentUuid))
  for (const send of unansweredSends) {
    const sentUuid = claudePromptUuidForSubmission(
      sessionId,
      agentJournalSubmissionKey(send.clientMessageId)
    )
    if (existing.has(sentUuid)) {
      continue
    }
    existing.add(sentUuid)
    retireWaiter(session, {
      resolve: () => {},
      acceptsResult: false,
      clientMessageId: send.clientMessageId,
      sentUuid,
      dispatchSequence: 0,
      requestedAt: send.requestedAt,
      // Restarted sends may already have started before exit; never reject them as unrun on lifecycle frames.
      commandLifecycle: 'started',
      replayContentKey: UNMATCHABLE_REPLAY_CONTENT_KEY
    })
  }
}
