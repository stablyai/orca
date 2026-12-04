// Lifecycle frames can reject only unstarted sends; completed alone leaves delivery uncertain.

import {
  agentSessionFailureFact,
  type SubmissionRejectionKind
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
  DISPATCH_DOUBT_PROVIDER_IDLE
} from '../../../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  rejectClaudeDispatchWaiters,
  releaseClaudeDispatchWaitersInDoubt
} from '../dispatch/claude-structured-dispatch'
import { claudeDispatchRejection } from '../dispatch/claude-structured-dispatch-content'
import {
  forgetOverflowDispatchWaiter,
  overflowDispatchWaiters
} from '../dispatch/claude-structured-dispatch-waiters'
import { readClaudeFrameString } from '../startup/claude-structured-init-proof'
import { claudeText } from '../journal/claude-structured-item-translation'
import { isRootClaudeFrame } from './claude-turn-opening'
import type { ClaudeLateDispatchSettlement } from './claude-replay-turn-resolution'
import type { ClaudeStartedSend } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

const UNSTARTED_VERDICT = {
  cancelled: 'cancelled',
  discarded: 'notDelivered',
  refused: 'providerRejected'
} satisfies Record<string, SubmissionRejectionKind>

function isTerminalState(state: unknown): state is keyof typeof UNSTARTED_VERDICT {
  return state === 'cancelled' || state === 'discarded' || state === 'refused'
}

export function observeClaudeCommandLifecycle(
  session: ClaudeSession,
  message: Record<string, unknown>,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  const commandUuid = readClaudeFrameString(message, 'command_uuid')
  // Echoed sends leave both lists and cannot be rejected here.
  const waiter = [...session.dispatchWaiters, ...session.retiredDispatchWaiters].find(
    (candidate) => candidate.sentUuid === commandUuid
  )
  const state = message.state
  if (!waiter) {
    const overflow = commandUuid ? overflowDispatchWaiters(session)?.get(commandUuid) : undefined
    if (!overflow || !commandUuid) {
      return
    }
    if (state === 'started' || (state === 'queued' && overflow.commandLifecycle !== 'started')) {
      overflow.commandLifecycle = state
    } else if (isTerminalState(state) && overflow.commandLifecycle === 'started') {
      delete overflow.commandLifecycle
      onSettledLate?.({
        clientMessageId: overflow.clientMessageId,
        state: 'unknown',
        reason: DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED
      })
    } else if (isTerminalState(state)) {
      forgetOverflowDispatchWaiter(session, commandUuid)
      onSettledLate?.({
        clientMessageId: overflow.clientMessageId,
        state: 'rejected',
        unrun: true,
        ...claudeDispatchRejection(agentSessionFailureFact(UNSTARTED_VERDICT[state]))
      })
    } else if (state === 'completed' && overflow.commandLifecycle === 'queued') {
      delete overflow.commandLifecycle
      onSettledLate?.({
        clientMessageId: overflow.clientMessageId,
        state: 'unknown',
        reason: DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED
      })
    }
    return
  }
  if (state === 'started' || (state === 'queued' && waiter.commandLifecycle !== 'started')) {
    // Redelivery can emit queued again after started.
    waiter.commandLifecycle = state
  } else if (isTerminalState(state) && waiter.commandLifecycle === 'started') {
    delete waiter.commandLifecycle
    releaseClaudeDispatchWaitersInDoubt(
      session,
      [waiter],
      DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
      onSettledLate
    )
  } else if (isTerminalState(state)) {
    rejectClaudeDispatchWaiters(
      session,
      [waiter.sentUuid],
      agentSessionFailureFact(UNSTARTED_VERDICT[state]),
      onSettledLate
    )
  } else if (
    state === 'completed' &&
    waiter.commandLifecycle !== 'started' &&
    (!waiter.retired || waiter.commandLifecycle !== undefined)
  ) {
    releaseClaudeDispatchWaitersInDoubt(
      session,
      [waiter],
      DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
      onSettledLate
    )
  }
}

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

/** Claude also announces resume replays, hook titles and Orca's own renames; only a title inside the
 *  user's started rename send is the user's. */
function claudeUserRenamedSession(
  session: ClaudeSession | null,
  message: Record<string, unknown>
): string | null {
  if (
    !session ||
    message.type !== 'system' ||
    message.subtype !== 'session_title_changed' ||
    !isRootClaudeFrame(message) ||
    !session.dispatchWaiters.some(
      (waiter) => waiter.renamesSession && waiter.commandLifecycle === 'started'
    )
  ) {
    return null
  }
  return claudeText(message.title)
}

type ClaudeFrameSendFacts = { startedSend?: ClaudeStartedSend; renamedTo?: string }
// Most frames carry neither fact; this runs on every frame, streaming deltas included.
const NO_SEND_FACTS: ClaudeFrameSendFacts = Object.freeze({})

/** Send facts read when the frame arrives: its delivery can run after the send's echo settles it. */
export function claudeFrameSendFacts(
  session: ClaudeSession | null,
  message: Record<string, unknown>,
  startsTurn: boolean
): ClaudeFrameSendFacts {
  const startedSend = !startsTurn && session ? claudeStartedUnechoedSend(session) : null
  const renamedTo = claudeUserRenamedSession(session, message)
  if (!startedSend && !renamedTo) {
    return NO_SEND_FACTS
  }
  return { ...(startedSend ? { startedSend } : {}), ...(renamedTo ? { renamedTo } : {}) }
}

/** Include settlements and provider-confirmed lifecycle holds until the host hears them. */
export function claudeHeldSends(session: ClaudeSession): ReadonlySet<string> {
  const held = new Set<string>([
    ...session.dispatchWaiters.flatMap((waiter) => waiter.clientMessageId ?? []),
    ...session.retiredDispatchWaiters.flatMap((waiter) =>
      waiter.commandLifecycle !== undefined && waiter.clientMessageId
        ? [waiter.clientMessageId]
        : []
    ),
    ...(session.unreportedSettlements ?? [])
  ])
  for (const entry of overflowDispatchWaiters(session)?.values() ?? []) {
    if (entry.commandLifecycle !== undefined) {
      held.add(entry.clientMessageId)
    }
  }
  return held
}

/** Pending lifecycle-tracked sends must keep the idle sweep from resting the child. */
export function claudeHoldsDispatch(session: ClaudeSession | undefined): boolean {
  if (!session) {
    return false
  }
  if (
    session.dispatchWaiters.some((waiter) => waiter.commandLifecycle !== undefined) ||
    session.retiredDispatchWaiters.some((waiter) => waiter.commandLifecycle !== undefined)
  ) {
    return true
  }
  for (const entry of overflowDispatchWaiters(session)?.values() ?? []) {
    if (entry.commandLifecycle !== undefined) {
      return true
    }
  }
  return false
}

/** Idle can precede queued work starting; release only started, unanswered sends as uncertain. */
export function releaseClaudeDispatchesUnansweredAtIdle(
  session: ClaudeSession,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  for (const waiter of session.retiredDispatchWaiters) {
    if (waiter.commandLifecycle === 'started') {
      delete waiter.commandLifecycle
      if (waiter.clientMessageId) {
        onSettledLate?.({
          clientMessageId: waiter.clientMessageId,
          state: 'unknown',
          reason: DISPATCH_DOUBT_PROVIDER_IDLE
        })
      }
    }
  }
  for (const entry of overflowDispatchWaiters(session)?.values() ?? []) {
    if (entry.commandLifecycle === 'started') {
      delete entry.commandLifecycle
      onSettledLate?.({
        clientMessageId: entry.clientMessageId,
        state: 'unknown',
        reason: DISPATCH_DOUBT_PROVIDER_IDLE
      })
    }
  }
  const started = session.dispatchWaiters.filter((waiter) => waiter.commandLifecycle === 'started')
  releaseClaudeDispatchWaitersInDoubt(session, started, DISPATCH_DOUBT_PROVIDER_IDLE, onSettledLate)
}
