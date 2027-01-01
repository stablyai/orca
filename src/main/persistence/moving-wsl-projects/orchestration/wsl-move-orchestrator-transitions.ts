/**
 * The orchestrator's pure state machine: which trigger may start a distro's move, and what each
 * preview, move result, distro check or user action leaves the distro in.
 */
import type { WslMoveOutcome } from './wsl-move-orchestrator-outcome'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { parkedMayStart, withNewBuildRetrySpent } from './wsl-move-orchestrator-park'
import {
  failedAttempt,
  wslMoveMovingFrom,
  WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS,
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS,
  WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS
} from './wsl-move-orchestrator-failures'
import {
  withoutWslMoveFailedTries,
  withWslMoveFailedTry,
  type WslMoveThrough
} from './wsl-move-orchestrator-failing'
import { withWslMoveOwnMoveNotice } from './wsl-move-orchestrator-notice'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'
import { wslMoveOrchestratorAnswerOf } from '#shared/wsl-move/wsl-move-orchestrator-answer'

export { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'
export {
  WSL_MOVE_ORCHESTRATOR_BACKOFF_MS,
  WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS,
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS,
  WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS,
  WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT
} from './wsl-move-orchestrator-failures'

export function newWslMoveOrchestratorRecord(
  distro: string,
  appVersion: string,
  now: number
): WslMoveOrchestratorRecord {
  // `answer: null` marks this build's record: a missing key means one from before the field.
  return {
    distro,
    state: { kind: 'pending' },
    attempts: 0,
    appVersion,
    updatedAt: now,
    answer: null
  }
}

/** Whether a trigger may preview the distro's move now. Never true while one runs. */
export function mayStartWslMove(
  record: WslMoveOrchestratorRecord,
  trigger: WslMoveOrchestratorTrigger,
  now: number,
  appVersion: string
): boolean {
  const { state } = record
  if (state.kind === 'moving') {
    return false
  }
  // The user's Move from `distro-replaced` moves to the new host; a gone distro has none.
  if (trigger === 'user') {
    return state.kind !== 'distro-gone'
  }
  // Stage 2 moves only distros that never answered the prompt, whatever state they reached since.
  // A wake may still resume the user's own Move to a new host, which keeps the answer until it starts.
  if (wslMoveOrchestratorAnswerOf(record) && !record.userAsked) {
    return false
  }
  switch (state.kind) {
    case 'idle':
    case 'pending':
    case 'deferred':
    case 'waiting-for-host':
    case 'done':
      return true
    case 'backoff':
      return now >= state.nextAttemptAt
    case 'parked':
      return parkedMayStart(
        state,
        record.appVersion !== appVersion,
        record.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
        record.oneMoreTryUsed !== undefined
      )
    case 'distro-gone':
    case 'distro-replaced':
      return false
  }
}

/** A move of this distro is due again: its timer checks go on, and may ready an idle host. */
export function wslMoveIsWaiting({ state }: WslMoveOrchestratorRecord): boolean {
  return (
    state.kind === 'deferred' ||
    state.kind === 'backoff' ||
    (state.kind === 'done' && state.nextCheckAt !== undefined)
  )
}

/** Ms until the timer re-checks this state; null when only a trigger may. */
export function wslMoveOrchestratorTimerDelay(
  record: WslMoveOrchestratorRecord,
  now: number
): number | null {
  const { state } = record
  if (state.kind === 'backoff') {
    return Math.max(0, state.nextAttemptAt - now)
  }
  if (state.kind === 'done' && state.nextCheckAt !== undefined) {
    return Math.max(0, state.nextCheckAt - now)
  }
  return state.kind === 'deferred'
    ? WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS[
        Math.min(state.rechecks, WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS.length - 1)
      ]
    : null
}

/** A done distro whose wait (if any) is over; unchanged when it was not waiting. */
function settledDone(record: WslMoveOrchestratorRecord, now: number): WslMoveOrchestratorRecord {
  const { state } = record
  if (state.kind !== 'done' || (state.nextCheckAt === undefined && state.waits === undefined)) {
    return record
  }
  return withWslMoveOrchestratorState(record, { kind: 'done', migrationId: state.migrationId }, now)
}

/**
 * The record after a preview or move result. `start` marks the move running; the caller runs it
 * and applies its result next.
 */
export const applyWslMoveOutcome: typeof outcomeRecord = (record, outcome, context) =>
  withWslMoveOwnMoveNotice(
    record,
    withNewBuildRetrySpent(
      record,
      withTriesCounted(record, outcomeRecord(record, outcome, context), outcome, context),
      context.appVersion
    ),
    outcome,
    context
  )

/** Not on `start`: a start that fails before it pauses anything never parks. */
export function wslMoveHostAnswered(outcome: WslMoveOutcome): boolean {
  const answered = outcome.next === 'done' || outcome.next === 'deferred'
  return answered || (outcome.next === 'idle' && Boolean(outcome.settled))
}

function withTriesCounted(
  before: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  outcome: Parameters<typeof outcomeRecord>[1],
  { now, paused, through }: Parameters<typeof outcomeRecord>[2]
): WslMoveOrchestratorRecord {
  // The start may only wait, uncounted; one that fails counts anew, and no check ends that.
  if (wslMoveHostAnswered(outcome) || (outcome.next === 'start' && through === 'check')) {
    return withoutWslMoveFailedTries(next, now, through)
  }
  // Failures after a pause and uncounted waits have their own limits, which park.
  const counts =
    outcome.next === 'transient' &&
    !paused &&
    next.state.kind === 'backoff' &&
    next.state.waits === undefined
  const isCheck = before.state.kind !== 'moving'
  return counts ? withWslMoveFailedTry(next, outcome.excused === true, now, isCheck) : next
}

function outcomeRecord(
  record: WslMoveOrchestratorRecord,
  outcome: Exclude<WslMoveOutcome, { next: 'distro-replaced' }>,
  context: {
    now: number
    appVersion: string
    trigger: WslMoveOrchestratorTrigger
    through: WslMoveThrough
    /** The move's own result, and it paused the user's terminals. */
    paused?: boolean
  }
): WslMoveOrchestratorRecord {
  const { now, appVersion } = context
  switch (outcome.next) {
    case 'start':
      return withWslMoveOrchestratorState(record, wslMoveMovingFrom(record.state), now)
    case 'stay':
      // Another run of this process owns the move; this one must not stay marked running.
      return record.state.kind === 'moving'
        ? withWslMoveOrchestratorState(record, { kind: 'pending' }, now)
        : record
    case 'idle':
      // A distro moved earlier stays done: nothing new to move is its normal answer.
      return record.state.kind === 'done'
        ? settledDone(record, now)
        : withWslMoveOrchestratorState(record, { kind: 'idle' }, now)
    case 'deferred': {
      if (context.paused && record.attempts >= WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS) {
        return failedAttempt(
          record,
          { reason: 'wsl_move_terminals_blocked' },
          now,
          appVersion,
          true
        )
      }
      // Only timer re-checks lengthen the wait; a wake or the user starts it short again. A move
      // that paused terminals before it was refused waits longest: each try pauses them again.
      const rechecks = context.paused
        ? WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS.length - 1
        : context.trigger === 'timer' && record.state.kind === 'deferred'
          ? record.state.rechecks + 1
          : 0
      return withWslMoveOrchestratorState(
        record,
        { kind: 'deferred', blockers: outcome.blockers, rechecks },
        now
      )
    }
    case 'transient':
      return failedAttempt(record, outcome, now, appVersion, context.paused === true)
    case 'parked':
      return outcome.reason === 'not-now'
        ? withWslMoveOrchestratorState(
            record,
            { kind: 'parked', reason: 'not-now', until: now + WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS },
            now,
            // A cancel is not the user's answer; an answer they already gave stays.
            { answer: wslMoveOrchestratorAnswerOf(record) ?? null }
          )
        : withWslMoveOrchestratorState(
            record,
            {
              kind: 'parked',
              reason: outcome.reason,
              ...(outcome.conflictPath ? { conflictPath: outcome.conflictPath } : {})
            },
            now,
            // Refused after the move slept the user's terminals: an attempt, counted in total.
            // Too large is this build's one answer, even when its record is an older build's.
            context.paused &&
              (outcome.reason === 'export-incomplete' || outcome.reason === 'manifest-too-large')
              ? { attempts: record.attempts + 1, appVersion }
              : outcome.reason === 'manifest-too-large'
                ? { appVersion }
                : {}
          )
    case 'waiting':
      return withWslMoveOrchestratorState(
        record,
        { kind: 'waiting-for-host', migrationId: outcome.migrationId },
        now,
        {
          ...(record.oneMoreTryUsed ? { oneMoreTryUsed: 'cut-off' } : {}),
          ...(record.userAsked ? {} : { lostMove: outcome.migrationId })
        }
      )
    case 'done':
      return withWslMoveOrchestratorState(
        record,
        {
          kind: 'done',
          migrationId: outcome.migrationId,
          // Orca goes on by itself with the projects this move could not carry too.
          ...(outcome.later ? { nextCheckAt: now + WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS } : {})
        },
        now,
        { attempts: 0, oneMoreTryUsed: undefined, lostMove: undefined, appVersion }
      )
  }
}
