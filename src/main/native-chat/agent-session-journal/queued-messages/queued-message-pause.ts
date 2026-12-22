import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type * as journalTypes from '../../../../shared/agent-session/journal/agent-session-journal-types'
// Derive pauses from journal state: failed turns, personal Stop, clear and reopen.
// Later accepted turns/Resume lift pauses; per-card holds still require their own action.

import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import {
  journalQueueReopenBoundary,
  journalUserStopInForce,
  type JournalQueuePauseMarks,
  type JournalReopenFloor
} from './queued-message-pause-marks'

export type QueuePauseReason = 'stopped' | 'failed' | 'cleared' | 'restarted'

export type DerivedQueuePause = {
  reason: QueuePauseReason
  /** Clear holds exact IDs; other pauses use the cursor boundary. */
  since: AgentJournalCursor | null
  messageIds?: readonly string[]
  /** Other agents' mail runs as the next turn: no usage-limited request waits on automatic continue. */
  mailRuns?: true
  /** The failed turn itself stopped at a usage limit. */
  usageLimit?: true
  /** In a group nobody resumes a bot: everything waits only while Orca is about to carry a cut
   *  answer on, new posts included, and goes on past any other pause. */
  room?: 'waits' | 'goes-on'
}

type QueueCard = {
  recovers?: string
  messageId?: string
  state: string
  holdReason: string | null
  queuedAt: AgentJournalCursor | null
  unattended?: boolean
  body?: journalTypes.AgentJournalMessageItem
}

/** Restate clear-lift first, then active Stop/reopen marks so the lift cannot erase them. */
export type JournalQueuePauseRestatement = {
  lifted: boolean
  failureHeld?: boolean
  liveStop: JournalStopEvent | null
  reopened: boolean
  cleared?: { operationId: string; messageIds: string[]; lifted?: true }
}

export function journalQueuePauseRestatement(
  marks: JournalQueuePauseMarks,
  latestAcceptedTurnSequence: number,
  pauses: readonly DerivedQueuePause[],
  latestPersonAcceptedTurnSequence = latestAcceptedTurnSequence
): JournalQueuePauseRestatement {
  return {
    lifted: latestAcceptedTurnSequence > 0 || marks.resumedSequence > 0,
    failureHeld: pauses.some((pause) => pause.reason === 'failed'),
    liveStop: journalUserStopInForce(marks, latestPersonAcceptedTurnSequence)?.event ?? null,
    reopened: pauses.some((pause) => pause.reason === 'restarted'),
    ...(marks.cleared
      ? {
          cleared: {
            operationId: marks.cleared.operationId,
            messageIds: [...(pauses.find((pause) => pause.reason === 'cleared')?.messageIds ?? [])],
            ...(!pauses.some((pause) => pause.reason === 'cleared')
              ? { lifted: true as const }
              : {})
          }
        }
      : {})
  }
}

/** A steer joins the same turn, and a Resume written before the failure cannot waive it. A rebuilt
 * failure sits at the rebuild point, so a Resume at that point was written before it too. */
export function failedQueueTurnSequence(failedAt: number, resumedSequence: number): number {
  return failedAt > 0 && failedAt >= resumedSequence ? failedAt : 0
}

export type QueuePauseFacts = {
  epoch: string
  marks: JournalQueuePauseMarks
  latestAcceptedTurnSequence: number
  latestPersonAcceptedTurnSequence?: number
  mailHeldSequence?: number
  failedAt?: number
  /** Whether the failed turn itself stopped at a usage limit, command turns included. */
  failedAtUsageLimit?: boolean
  /** Whether the failed turn's usage limit holds other agents' mail for automatic continue: a request
   *  turn's own limit, or a command turn that hit a usage limit only while the chat's cut stands. */
  limitAwaitsContinue?: boolean
  /** Orca will still continue at a known time, or its continue is on its way; one that could not
   *  start ends this. Read only for a group's seat. */
  limitCarriesOn?: boolean
  /** The chat is a bot's seat in a group. */
  roomSeat?: boolean
  reopenFloor: JournalReopenFloor | null
}
export type QueuePauseContext = QueuePauseFacts & {
  pauses: readonly DerivedQueuePause[]
  clearMembers: ReadonlySet<string>
}

/** Boundaries are independent of row revisions; exact clear membership is prepared only when changed. */
export function createQueuePauseContext(
  input: QueuePauseFacts,
  clearMembers: ReadonlySet<string> = new Set(input.marks.cleared?.messageIds)
): QueuePauseContext {
  const { epoch, marks, latestAcceptedTurnSequence } = input
  const pauses: DerivedQueuePause[] = []
  const stop = journalUserStopInForce(
    marks,
    input.latestPersonAcceptedTurnSequence ?? latestAcceptedTurnSequence
  )
  if (stop) {
    pauses.push({ reason: 'stopped', since: { epoch, sequence: stop.sequence } })
  }
  const failed = failedQueueTurnSequence(input.failedAt ?? 0, marks.resumedSequence)
  if (failed) {
    pauses.push({
      reason: 'failed',
      since: { epoch, sequence: failed },
      ...(input.limitAwaitsContinue === false ? { mailRuns: true as const } : {}),
      ...roomPause(input, !!input.limitAwaitsContinue && !!input.limitCarriesOn && !stop),
      ...(input.failedAtUsageLimit ? { usageLimit: true as const } : {})
    })
  }
  const cleared = marks.cleared
  if (cleared && !cleared.lifted) {
    pauses.push({ reason: 'cleared', since: { epoch, sequence: cleared.sequence } })
  }
  const sequence = journalQueueReopenBoundary(epoch, marks, input.reopenFloor)
  // What a close holds without the restart, after which Orca may yet carry an answer on.
  const unrestarted = { ...marks, restartReleasedSequence: Infinity }
  const closed = journalQueueReopenBoundary(epoch, unrestarted, input.reopenFloor)
  if (sequence > 0) {
    pauses.push({
      reason: 'restarted',
      since: { epoch, sequence },
      ...(sequence === input.mailHeldSequence ? { mailRuns: true as const } : {}),
      ...roomPause(input, sequence > closed)
    })
  }
  return { ...input, pauses, clearMembers }
}

const roomPause = (input: QueuePauseFacts, waits: boolean): Pick<DerivedQueuePause, 'room'> =>
  input.roomSeat ? { room: waits ? 'waits' : 'goes-on' } : {}

/** A group's new post joins the end of what already waits for Orca to carry an answer on. */
export function roomPostWaits(context: QueuePauseContext): boolean {
  const post = { state: 'waiting', holdReason: null, queuedAt: null }
  return context.pauses.some(
    (pause) => pause.room === 'waits' && contextPauseHolds(context, pause, post)
  )
}

function contextPauseHolds(
  context: QueuePauseContext,
  pause: DerivedQueuePause,
  card: QueueCard
): boolean {
  if (card.state !== 'waiting' || card.holdReason !== null) {
    return false
  }
  if (pause.reason === 'cleared') {
    return (
      context.clearMembers.has(card.messageId ?? '') &&
      heldSince(pause.since!.sequence, card, context)
    )
  }
  return (
    queuedBefore(pause, card) &&
    (pause.reason !== 'restarted' || heldSince(pause.since!.sequence, card, context))
  )
}

/** `passesFailure`: a pick with no held card ahead skips a failure owned by the agent it leaves. */
export function queuePauseHoldingInContext(
  context: QueuePauseContext,
  card: QueueCard,
  passesFailure = false
): DerivedQueuePause | undefined {
  return context.pauses.find(
    (pause) =>
      !(passesFailure && pause.reason === 'failed') && contextPauseHolds(context, pause, card)
  )
}

/** Full membership is needed only when publishing or restating the pause. */
export function deriveQueuePauses(
  input: QueuePauseFacts & { cards: readonly QueueCard[] }
): DerivedQueuePause[] {
  const context = createQueuePauseContext(input)
  return context.pauses.flatMap((pause) => {
    if (pause.reason === 'stopped' || pause.reason === 'failed') {
      return [pause]
    }
    const messageIds = input.cards.flatMap((card) =>
      card.messageId && contextPauseHolds(context, pause, card) ? [card.messageId] : []
    )
    return messageIds.length > 0 ? [{ ...pause, messageIds }] : []
  })
}

function heldSince(sequence: number, card: QueueCard, input: QueuePauseFacts): boolean {
  const accepted =
    card.unattended === false || card.body?.origin === 'automation-run'
      ? (input.latestPersonAcceptedTurnSequence ?? input.latestAcceptedTurnSequence)
      : input.latestAcceptedTurnSequence
  return sequence > Math.max(accepted, input.marks.resumedSequence)
}

const pauseMembership = new WeakMap<DerivedQueuePause, ReadonlySet<string>>()

function queuedBefore(pause: DerivedQueuePause, card: QueueCard): boolean {
  if ((pause.reason === 'stopped' || pause.mailRuns) && orchestrationMailNotice(card.body?.from)) {
    return false
  }
  // A command no person's composer holds, as a group room's /compact, has nobody to press Resume.
  const lifts = pause.reason === 'restarted' || pause.reason === 'failed'
  if (lifts && card.unattended && card.body?.command) {
    return false
  }
  if (pause.room && !orchestrationMailNotice(card.body?.from)) {
    return pause.room === 'waits'
  }
  if (pause.messageIds) {
    let members = pauseMembership.get(pause)
    if (!members) {
      members = new Set(pause.messageIds)
      pauseMembership.set(pause, members)
    }
    if (!members.has(card.messageId ?? '')) {
      return false
    }
  }
  if (pause.reason === 'failed') {
    return true
  }
  if (pause.reason === 'cleared') {
    return pause.messageIds !== undefined
  }
  const { since } = pause
  return (
    since === null ||
    card.queuedAt === null ||
    card.queuedAt.epoch !== since.epoch ||
    card.queuedAt.sequence < since.sequence
  )
}

/** A failed-turn pause keeping other agents' mail until automatic continue resumes the request. */
export function failureHoldsMail(pause: DerivedQueuePause): boolean {
  return pause.reason === 'failed' && !pause.mailRuns
}

/** Share pause selection across drain, consume and publication; an empty Stop cannot hide a restart. */
export function queuePauseHolding(
  pauses: readonly DerivedQueuePause[],
  card: QueueCard
): DerivedQueuePause | undefined {
  if (card.state !== 'waiting' || card.holdReason !== null) {
    return undefined
  }
  return pauses.find((pause) => queuedBefore(pause, card))
}

/** Automatic claims skip held rows; a live edit lease is a barrier. */
export function nextSendableQueuedCard<T extends QueueCard & { messageId: string }>(
  pauses: readonly DerivedQueuePause[],
  cards: readonly T[],
  editHeld: ReadonlySet<string> = new Set()
): T | null {
  for (const card of cards) {
    if (editHeld.has(card.messageId)) {
      return null
    }
    if (card.state === 'waiting' && card.holdReason === null && !queuePauseHolding(pauses, card)) {
      return card
    }
  }
  return null
}

/** Resume applies when any waiting row is held by a queue pause. */
export function resumableQueuePause(
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueueCard[]
): DerivedQueuePause | null {
  for (const card of cards) {
    const holding = queuePauseHolding(pauses, card)
    if (holding) {
      return holding
    }
  }
  return null
}

/** A clear hides the queue-wide pause banner. A newer reopen outranks Stop and failure, and shows
 *  for held personal messages or automation runs. Held mail alone waits silently. */
export function visibleResumableQueuePause(
  pauses: readonly DerivedQueuePause[],
  cards: readonly QueueCard[]
): DerivedQueuePause | null {
  if (pauses.some((pause) => pause.reason === 'cleared')) {
    return null
  }
  const visible = Math.max(
    0,
    ...pauses
      .filter((pause) => pause.reason === 'stopped' || pause.reason === 'failed')
      .map((pause) => pause.since?.sequence ?? 0)
  )
  const reopened = pauses.find(
    (pause) =>
      pause.reason === 'restarted' && (!visible || !pause.since || visible < pause.since.sequence)
  )
  const pause = reopened ?? resumableQueuePause(pauses, cards)
  if (pause?.reason !== 'restarted') {
    return pause
  }
  return cards.some((card) => queuePauseHoldsVisibleCard(pause, card)) ? pause : null
}

function queuePauseHoldsVisibleCard(pause: DerivedQueuePause, card: QueueCard): boolean {
  return (
    card.state === 'waiting' &&
    card.holdReason === null &&
    (card.unattended !== true || card.body?.origin === 'automation-run') &&
    card.body?.from === undefined &&
    queuedBefore(pause, card)
  )
}

/** A turn sent after `pause` began that the agent has not answered yet and whose acceptance lifts
 *  the pause (`owesSend`), so the pause is not shown meanwhile; a refusal shows it again. A send
 *  made before a Stop lifts nothing, so it never counts. */
export function queuePauseLiftOnItsWay<
  Submission extends Pick<journalTypes.AgentJournalSubmission, 'dispatchState' | 'acceptedSequence'>
>(
  pause: DerivedQueuePause,
  submissions: readonly Submission[],
  owesSend: (submission: Submission) => boolean = () => true
): boolean {
  const anchor = pause.since?.sequence ?? 0
  return submissions.some(
    (submission) =>
      submission.dispatchState === 'pending' &&
      (submission.acceptedSequence ?? 0) > anchor &&
      owesSend(submission)
  )
}
