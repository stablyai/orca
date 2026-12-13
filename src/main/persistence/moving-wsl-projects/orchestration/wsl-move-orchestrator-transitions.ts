/**
 * The orchestrator's pure state machine: which trigger may start a distro's move, and what each
 * preview, move result, distro check (R38) or user action leaves the distro in.
 */
import type { WslMoveOutcome } from './wsl-move-orchestrator-outcome'
import { withUserAskSettled } from './wsl-move-orchestrator-record-compare'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { parkedMayStart, withNewBuildRetrySpent } from './wsl-move-orchestrator-park'
import { wslMoveOrchestratorAnswerOf } from '../../../../shared/wsl-move/wsl-move-orchestrator-answer'

/**
 * Delay after failed automatic attempt n; the attempt after the last delay parks if it fails.
 * Every attempt sleeps the user's terminals, so the count is in total, never per build.
 */
export const WSL_MOVE_ORCHESTRATOR_BACKOFF_MS = [30 * 60_000, 6 * 60 * 60_000] as const
export const WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS = WSL_MOVE_ORCHESTRATOR_BACKOFF_MS.length + 1
export const WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS = 7 * 24 * 60 * 60_000
/** Timer re-checks of a deferred move; after the last, it waits for a wake or the user. */
export const WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS = [60_000, 5 * 60_000, 30 * 60_000] as const
/** Waiting that is not a failed attempt, retried without costing one. */
export const WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS = 5 * 60_000
/**
 * Uncounted checks before the distro parks as stuck: a day of the app running at 5-minute
 * spacing. Counted, not timed, so days with the app closed never park a distro on launch.
 */
export const WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT =
  (24 * 60 * 60_000) / WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS
/**
 * Refusals that say nothing about this move: the window could not be asked for its panes, or an
 * earlier move of the distro is still finishing (desktop rewrite, retention, recovery).
 */
const UNCOUNTED_FAILURES = new Set(['wsl_move_window_unavailable', 'wsl_move_already_in_flight'])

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
        record.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS
      )
    case 'distro-gone':
    case 'distro-replaced':
      return false
  }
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
    ? (WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS[state.rechecks] ?? null)
    : null
}

/** The record in a new state, stamped now; shared with the user- and host-event transitions. */
export function withWslMoveOrchestratorState(
  record: WslMoveOrchestratorRecord,
  state: WslMoveOrchestratorState,
  now: number,
  changes: Partial<
    Pick<
      WslMoveOrchestratorRecord,
      'attempts' | 'appVersion' | 'answer' | 'userAsked' | 'userAskedAt' | 'autoMoveNotice'
    >
  > = {}
): WslMoveOrchestratorRecord {
  return withUserAskSettled({ ...record, ...changes, state, updatedAt: now })
}

/** Orca's own move tells the user what moved; the user's own move needs no notice. */
function ownMoveNotice(
  record: WslMoveOrchestratorRecord,
  context: { trigger: WslMoveOrchestratorTrigger },
  notice: NonNullable<WslMoveOrchestratorRecord['autoMoveNotice']>
): Pick<WslMoveOrchestratorRecord, 'autoMoveNotice'> {
  return context.trigger !== 'user' && !record.userAsked ? { autoMoveNotice: notice } : {}
}

/** A done distro whose wait (if any) is over; unchanged when it was not waiting. */
function settledDone(record: WslMoveOrchestratorRecord, now: number): WslMoveOrchestratorRecord {
  const { state } = record
  if (state.kind !== 'done' || (state.nextCheckAt === undefined && state.waits === undefined)) {
    return record
  }
  return withWslMoveOrchestratorState(record, { kind: 'done', migrationId: state.migrationId }, now)
}

/** Waiting costs no attempt, but it is re-checked and capped, so a stuck move cannot hide. */
function uncountedWait(
  record: WslMoveOrchestratorRecord,
  reason: string,
  now: number
): WslMoveOrchestratorRecord {
  const { state } = record
  const waits =
    ((state.kind === 'backoff' || state.kind === 'done') && state.waits !== undefined
      ? state.waits
      : 0) + 1
  if (waits >= WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT) {
    return withWslMoveOrchestratorState(record, { kind: 'parked', reason: 'stuck' }, now)
  }
  const nextAt = now + WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS
  // A finished distro stays done; new projects behind its settling move are re-checked.
  return withWslMoveOrchestratorState(
    record,
    state.kind === 'done'
      ? { kind: 'done', migrationId: state.migrationId, nextCheckAt: nextAt, waits }
      : { kind: 'backoff', nextAttemptAt: nextAt, reason, waits },
    now
  )
}

function failedAttempt(
  record: WslMoveOrchestratorRecord,
  reason: string,
  now: number,
  appVersion: string
): WslMoveOrchestratorRecord {
  if (UNCOUNTED_FAILURES.has(reason)) {
    return uncountedWait(record, reason, now)
  }
  // In total: a new build does not start a fresh count (only a success or the user's Retry does).
  const attempts = record.attempts + 1
  const counted = { attempts, appVersion }
  // One retry, then the host waits for a newer build: from a backoff, or after a new version.
  const updateStillRequired =
    reason === 'wsl_move_host_update_required' &&
    ((record.state.kind === 'backoff' && record.state.reason === reason) ||
      (record.state.kind === 'parked' && record.state.reason === 'host-update-required'))
  if (updateStillRequired) {
    return withWslMoveOrchestratorState(
      record,
      { kind: 'parked', reason: 'host-update-required' },
      now,
      counted
    )
  }
  if (attempts >= WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS) {
    return withWslMoveOrchestratorState(
      record,
      { kind: 'parked', reason: 'attempts-exhausted' },
      now,
      counted
    )
  }
  const delay = WSL_MOVE_ORCHESTRATOR_BACKOFF_MS[attempts - 1]
  return withWslMoveOrchestratorState(
    record,
    { kind: 'backoff', nextAttemptAt: now + delay, reason },
    now,
    counted
  )
}

/**
 * The record after a preview or move result. `start` marks the move running; the caller runs it
 * and applies its result next.
 */
export const applyWslMoveOutcome: typeof outcomeRecord = (record, outcome, context) =>
  withNewBuildRetrySpent(record, outcomeRecord(record, outcome, context), context.appVersion)

function outcomeRecord(
  record: WslMoveOrchestratorRecord,
  outcome: WslMoveOutcome,
  context: {
    now: number
    appVersion: string
    trigger: WslMoveOrchestratorTrigger
    /** The move's own result, after its pause: an export refusal then slept terminals. */
    fromStart?: boolean
  }
): WslMoveOrchestratorRecord {
  const { now, appVersion } = context
  switch (outcome.next) {
    case 'start':
      return withWslMoveOrchestratorState(record, { kind: 'moving' }, now)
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
      // Only timer re-checks spend the series; a wake or the user starts it again.
      const rechecks =
        context.trigger === 'timer' && record.state.kind === 'deferred'
          ? record.state.rechecks + 1
          : 0
      return withWslMoveOrchestratorState(
        record,
        { kind: 'deferred', blockers: outcome.blockers, rechecks },
        now
      )
    }
    case 'transient':
      return failedAttempt(record, outcome.reason, now, appVersion)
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
            context.fromStart && outcome.reason === 'export-incomplete'
              ? { attempts: record.attempts + 1, appVersion }
              : {}
          )
    case 'waiting':
      return withWslMoveOrchestratorState(
        record,
        { kind: 'waiting-for-host', migrationId: outcome.migrationId },
        now,
        ownMoveNotice(record, context, { migrationId: outcome.migrationId, pending: true })
      )
    case 'done':
      return withWslMoveOrchestratorState(
        record,
        { kind: 'done', migrationId: outcome.migrationId },
        now,
        {
          attempts: 0,
          appVersion,
          ...ownMoveNotice(record, context, { migrationId: outcome.migrationId })
        }
      )
  }
}
