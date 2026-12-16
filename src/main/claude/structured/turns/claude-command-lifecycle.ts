import { settleClaudeDispatchWaiter } from '../dispatch/claude-structured-dispatch-waiters'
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
  releaseClaudeDispatchWaitersInDoubt,
  settleCancelledClaudeDispatchWaiters
} from '../dispatch/claude-structured-dispatch'
import { readClaudeFrameString } from '../startup/claude-structured-init-proof'
import { claudeText } from '../journal/claude-structured-item-translation'
import { claudeFrameInputUuid, isRootClaudeFrame } from './claude-turn-opening'
import { claudeReplayOpener, hasClaudeReplayOpenerContender } from './claude-replay-opener'
import type { ClaudeLateDispatchSettlement } from './claude-replay-turn-resolution'
import type { ClaudeDispatchWaiter, ClaudeStartedSend } from '../claude-structured-dispatch-state'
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
  const waiter = [...session.dispatchWaiters, ...session.retiredDispatchWaiters].find(
    (candidate) => candidate.sentUuid === commandUuid
  )
  if (!waiter) {
    return
  }
  const state = message.state
  if (state === 'started' || (state === 'queued' && waiter.commandLifecycle !== 'started')) {
    // Redelivery can emit queued again after started.
    waiter.commandLifecycle = state
    return
  }
  if (waiter.echoUuid) {
    return
  }
  if (isTerminalState(state) && waiter.commandLifecycle === 'started') {
    if (!waiter.doubtReported) {
      releaseClaudeDispatchWaitersInDoubt(
        session,
        [waiter],
        DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
        onSettledLate
      )
    }
  } else if (isTerminalState(state)) {
    rejectClaudeDispatchWaiters(
      session,
      [waiter.sentUuid],
      agentSessionFailureFact(UNSTARTED_VERDICT[state]),
      onSettledLate
    )
  } else if (state === 'completed' && waiter.commandLifecycle !== 'started' && !waiter.retired) {
    releaseClaudeDispatchWaitersInDoubt(
      session,
      [waiter],
      DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
      onSettledLate
    )
  }
}

/** Local commands such as `/goal` can output before their echo. */
export function claudeStartedUnechoedSend(session: ClaudeSession): ClaudeStartedSend | null {
  return claudeSendFact(
    session.dispatchWaiters.find(
      (waiter) =>
        waiter.clientMessageId && !waiter.echoUuid && waiter.commandLifecycle === 'started'
    )
  )
}

function claudeSendFact(waiter: ClaudeDispatchWaiter | undefined): ClaudeStartedSend | null {
  return waiter?.clientMessageId
    ? {
        clientMessageId: waiter.clientMessageId,
        ...(waiter.requestedAt === null ? {} : { requestedAt: waiter.requestedAt })
      }
    : null
}

function claudeRootOutputSend(
  session: ClaudeSession,
  inputUuid: string | null
): ClaudeStartedSend | null {
  const waiter = session.dispatchWaiters.find((candidate) =>
    inputUuid === null
      ? candidate.clientMessageId !== null &&
        candidate.commandLifecycle === 'started' &&
        !candidate.steers
      : candidate.sentUuid === inputUuid &&
        (!candidate.steers ||
          candidate.echoUuid !== undefined ||
          candidate.commandLifecycle === 'started')
  )
  return inputUuid === null && waiter && hasClaudeReplayOpenerContender(session, waiter)
    ? null
    : claudeSendFact(waiter)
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
  const rootOutput =
    isRootClaudeFrame(message) && (message.type === 'assistant' || message.type === 'stream_event')
  const startedSend =
    !startsTurn && session
      ? rootOutput
        ? message.session_id === session.providerSessionId
          ? claudeRootOutputSend(session, claudeFrameInputUuid(message))
          : null
        : claudeStartedUnechoedSend(session)
      : null
  const renamedTo = claudeUserRenamedSession(session, message)
  if (!startedSend && !renamedTo) {
    return NO_SEND_FACTS
  }
  return { ...(startedSend ? { startedSend } : {}), ...(renamedTo ? { renamedTo } : {}) }
}

/** Include settlements until the host hears them, avoiding a gap in dispatch ownership. */
export function claudeHeldSends(session: ClaudeSession): ReadonlySet<string> {
  return new Set([
    ...session.dispatchWaiters.flatMap((waiter) => waiter.clientMessageId ?? []),
    ...(session.unreportedSettlements ?? [])
  ])
}

/** Pending lifecycle-tracked sends must keep the idle sweep from resting the child. */
export function claudeHoldsDispatch(session: ClaudeSession | undefined): boolean {
  return (
    session?.dispatchWaiters.some(
      (waiter) => waiter.echoUuid || waiter.commandLifecycle !== undefined
    ) ?? false
  )
}

/** Idle can precede queued work starting; release only started, unanswered sends as uncertain. */
export function releaseClaudeDispatchesUnansweredAtIdle(
  session: ClaudeSession,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  const started = session.dispatchWaiters.filter((waiter) => waiter.commandLifecycle === 'started')
  releaseClaudeDispatchWaitersInDoubt(session, started, DISPATCH_DOUBT_PROVIDER_IDLE, onSettledLate)
}

export function settleInterruptedClaudeInput(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  receiptUuid: string,
  namedStopTarget: boolean,
  onSettledLate?: ClaudeLateDispatchSettlement
): void {
  // Stop may confirm delivery, but never establishes ownership or folded membership.
  const opener = claudeReplayOpener(session, waiter)
  if (namedStopTarget && !opener && !waiter.echoUuid) {
    if (waiter.commandLifecycle === 'started') {
      releaseClaudeDispatchWaitersInDoubt(
        session,
        [waiter],
        DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED,
        onSettledLate
      )
      return
    }
    if (!waiter.acceptsResult) {
      settleCancelledClaudeDispatchWaiters(session, [waiter.sentUuid], onSettledLate)
      return
    }
  }
  settleClaudeDispatchWaiter(
    session,
    waiter,
    receiptUuid,
    onSettledLate,
    opener === 'ambiguous' ? undefined : opener
  )
}
