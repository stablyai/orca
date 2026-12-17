import { memoryJournalMap } from '../journal-memory-collections'
import { getJournalInputOrder } from '../input-order/journal-input-order-registry'
// All turn-end writers apply this rule on the journal lane. Session-ending Stop bindings are memory-only
// and disappear on relaunch; success verdicts, ends observed before Stop, and failures long after it
// retain their meaning.

import type {
  AgentJournalItemBody,
  AgentJournalSubmission,
  AgentJournalTurnItem,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalReducerState } from '../projection/journal-reducer'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import type {
  JournalQueuePauseMarks,
  JournalStopSettle
} from '../queued-messages/queued-message-pause-marks'

export type JournalLatestStop = NonNullable<JournalQueuePauseMarks['latestStop']>

export function stopIsAPersons(reason: JournalStopEvent['reason']): boolean {
  switch (reason) {
    case 'user-stop':
    case 'user-close':
      return true
    case 'own-turn-close':
    case 'context-clear':
    case 'host-stop':
    case 'evict':
      return false
  }
}

/** The verdict a Stop gives the turn it ends; null when Orca's stop leaves the cut unexplained. */
function stopTurnOutcome(reason: JournalStopEvent['reason']): 'cancellation' | 'success' | null {
  switch (reason) {
    case 'user-stop':
    case 'user-close':
      return 'cancellation'
    case 'own-turn-close':
      return 'success'
    case 'context-clear':
    case 'host-stop':
    case 'evict':
      return null
  }
}

type TurnEndState = Pick<
  JournalReducerState,
  'items' | 'queuePauseMarks' | 'submissions' | 'aliases'
>

/** Accepted openers may precede their turn row; steers/folds into running turns open none. */
export function latestAcceptedSendUnopened(state: JournalReducerState): boolean {
  return state.queries.latestAcceptedUnopened(state)
}

export function memoryLatestAcceptedSendUnopened(state: JournalReducerState): boolean {
  let latest: { submission: AgentJournalSubmission; sequence: number } | undefined
  const owner = getJournalInputOrder(state)!
  for (const item of memoryJournalMap(state.items).values()) {
    const submission = owner.inputForItem(item.itemId)
    if (
      submission?.dispatchState === 'accepted' &&
      item.turnScope?.kind !== 'turn' &&
      (!latest ||
        item.sequence > latest.sequence ||
        (item.sequence === latest.sequence &&
          owner.inputOrdinal(submission.clientMessageId) >
            owner.inputOrdinal(latest.submission.clientMessageId)))
    ) {
      latest = { submission, sequence: item.sequence }
    }
  }
  if (!latest) {
    return false
  }
  for (const item of memoryJournalMap(state.items).values()) {
    const opener = readAgentJournalTurn(item.body)?.userItemId
    if (opener && owner.inputForItem(state.aliases.get(opener) ?? opener) === latest.submission) {
      return false
    }
  }
  return true
}

/** A session-ending Stop owns every turn ending while it settles; a targeted Stop owns its turn. */
function stopOwnsTurn(stop: JournalLatestStop, turnId: string): boolean {
  if (stopTurnOutcome(stop.event.reason) === null) {
    return false
  }
  return Boolean(
    stop.settle?.settling || stop.settle?.turnId === turnId || stop.event.turnId === turnId
  )
}

/** Ends observed before Stop keep their meaning even if written later. */
function stopDecidedTurnOutcome(
  state: TurnEndState,
  turnId: string,
  endedAt: number | undefined
): 'cancellation' | 'success' | null {
  const stop = state.queuePauseMarks.latestStop
  return stop !== null &&
    stopOwnsTurn(stop, turnId) &&
    (endedAt === undefined || endedAt >= stop.event.at)
    ? stopTurnOutcome(stop.event.reason)
    : null
}

/** Let writers defer to personal or own-turn Stop before ending a turn; null denotes work without a turn. */
export function personStopDecidesTurn(
  state: TurnEndState,
  turnId: string | null,
  endedAt?: number
): boolean {
  const stop = state.queuePauseMarks.latestStop
  if (stop === null || stopTurnOutcome(stop.event.reason) === null) {
    return false
  }
  if (turnId === null) {
    return stop.settle?.settling === true
  }
  return stopDecidedTurnOutcome(state, turnId, endedAt) !== null
}

/** Until its child closes, a session-ending Stop owns all turns; other callers stay unnamed-only. */
export function beginJournalStopSettle(
  state: Pick<JournalReducerState, 'queuePauseMarks'>,
  endsSession = false
): JournalStopSettle | null {
  const stop = state.queuePauseMarks.latestStop
  const targeted = !endsSession && stop?.event.turnId !== undefined
  if (stop === null || targeted || stopTurnOutcome(stop.event.reason) === null) {
    return null
  }
  // Repeated Stop preserves the earlier bound turn.
  stop.settle = { settling: true, ...(stop.settle?.turnId ? { turnId: stop.settle.turnId } : {}) }
  return stop.settle
}

/** How soon after a person's Stop a provider's failure for that turn is the Stop's: an interrupt's
 *  round trip and Codex's stop grace fit well inside it; a crash later than this is its own. */
export const STOP_DECIDES_FAILURE_MS = 30_000

/** A turn end the Stop rule may decide: an end with no verdict, an unsteered abort cancellation, or
 *  a provider failure (an interrupt that aborts a request can surface as one, as Claude's error results do). */
export function turnEndStopMayDecide(body: AgentJournalItemBody): boolean {
  return (
    body.kind === 'turn' &&
    ((body.state === 'interrupted' &&
      (body.outcome === undefined || (!body.steered && body.outcome === 'cancellation'))) ||
      body.outcome === 'failure')
  )
}

function stopDecidedFailureOutcome(
  state: TurnEndState,
  turnId: string,
  endedAt: number | undefined
): 'cancellation' | 'success' | null {
  const stop = state.queuePauseMarks.latestStop
  return stop !== null &&
    endedAt !== undefined &&
    endedAt - stop.event.at <= STOP_DECIDES_FAILURE_MS
    ? stopDecidedTurnOutcome(state, turnId, endedAt)
    : null
}

/** A failure the Stop owning this turn caused: it ended at or after that Stop and within
 *  the window after it. The one rule for a turn's failed end and for its error rows. */
export function personStopDecidesFailure(
  state: TurnEndState,
  turnId: string,
  endedAt: number | undefined
): boolean {
  return stopDecidedFailureOutcome(state, turnId, endedAt) !== null
}

// A restore may keep an end's clock only to the second.
const SECOND_MS = 1_000
const toSecond = (at: number, round: (value: number) => number) => round(at / SECOND_MS) * SECOND_MS

/** The stopped end's own clock as a restore kept it, to the second: a whole second the stopped end
 *  rounds to, at the Stop's second or later and within its window. */
// Doesn't check the Stop's turn or that previousAt follows the Stop: keepsStoppedEnd calls it only
// after a Stop-decided end of this same turn.
function restoredStoppedEnd(state: TurnEndState, previousAt: number, at: number): boolean {
  const stop = state.queuePauseMarks.latestStop
  return (
    stop !== null &&
    stopTurnOutcome(stop.event.reason) !== null &&
    at % SECOND_MS === 0 &&
    (toSecond(previousAt, Math.floor) === at || toSecond(previousAt, Math.round) === at) &&
    at >= toSecond(stop.event.at, Math.floor) &&
    at - stop.event.at <= STOP_DECIDES_FAILURE_MS
  )
}

/** The same end of a turn a Stop already decided, written again: its own write at the same time,
 *  a repeated interrupted end, a failure for it within that Stop's window (a provider's completion
 *  after the Stop's own settle, a duplicate completion), or one whose clock a restore lost or rounded. */
function keepsStoppedEnd(
  state: TurnEndState,
  previous: AgentJournalTurnLifecycle,
  body: AgentJournalTurnItem
): 'cancellation' | 'success' | null {
  const stop = state.queuePauseMarks.latestStop
  const outcome = stop ? stopTurnOutcome(stop.event.reason) : null
  if (outcome === null || previous.outcome !== outcome || previous.turnId !== body.turnId) {
    return null
  }
  if (previous.completedAt === body.completedAt) {
    return outcome
  }
  if (body.outcome !== 'failure') {
    return stopDecidedTurnOutcome(state, body.turnId, body.completedAt)
  }
  if (body.completedAt === undefined) {
    return outcome
  }
  return personStopDecidesFailure(state, body.turnId, body.completedAt) ||
    (previous.completedAt !== undefined &&
      restoredStoppedEnd(state, previous.completedAt, body.completedAt))
    ? outcome
    : null
}

/** Preserve success verdicts and already-ended turns; otherwise apply the latest matching personal
 *  or own-turn Stop. A failure reads as the Stop's only when it ended soon after that Stop. */
export function turnEndAfterStop(
  state: TurnEndState,
  itemId: string,
  body: AgentJournalItemBody
): AgentJournalItemBody {
  if (body.kind !== 'turn' || !turnEndStopMayDecide(body)) {
    return body
  }
  const previous = readAgentJournalTurn(state.items.get(itemId)?.body)
  if (previous && previous.state !== 'running' && previous.state !== 'unverifiable') {
    // A later revision of the end the Stop already decided keeps that verdict; any other
    // already-written end predates this Stop.
    const kept = keepsStoppedEnd(state, previous, body)
    return kept ? { ...body, state: previous.state, outcome: kept } : body
  }
  const outcome =
    body.outcome === 'failure'
      ? stopDecidedFailureOutcome(state, body.turnId, body.completedAt)
      : stopDecidedTurnOutcome(state, body.turnId, body.completedAt)
  return outcome ? { ...body, state: 'interrupted', outcome } : body
}
