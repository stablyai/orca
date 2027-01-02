/**
 * What a failed move leaves the distro in. Only a failure after the move paused the user's
 * terminals is an attempt, counted in total (never per build): those are what disturb the user.
 * Failures that paused nothing (the host unreachable or out of date) back off on their own.
 */
import type {
  WslMoveOpenTerminals,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { WSL_MOVE_TERMINALS_STARTED_DETAIL } from '#shared/wsl-move/wsl-move-driver-types'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'

/** Delay after failed attempt n; the attempt after the last delay parks if it fails. */
export const WSL_MOVE_ORCHESTRATOR_BACKOFF_MS = [30 * 60_000, 6 * 60 * 60_000] as const
/** A first pause that failed and was undone is often a passing clash with something just opened. */
const WSL_MOVE_ORCHESTRATOR_FIRST_UNDONE_RETRY_MS = 2 * 60_000
export const WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS = WSL_MOVE_ORCHESTRATOR_BACKOFF_MS.length + 1
/** Delay once the attempts are spent, when something merely changed meanwhile. */
const WSL_MOVE_ORCHESTRATOR_DAILY_RETRY_MS = 24 * 60 * 60_000
/** Delay after the nth failure in a row that paused nothing; the last repeats, never parks. */
export const WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS = [
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  6 * 60 * 60_000
] as const
export const WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS = 7 * 24 * 60 * 60_000
/** Timer re-checks of a deferred move; the last delay repeats, and none spends an attempt. */
export const WSL_MOVE_ORCHESTRATOR_DEFERRED_RECHECK_MS = [60_000, 5 * 60_000, 30 * 60_000] as const
/** Waiting that is not a failed attempt, retried without costing one. */
export const WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS = 5 * 60_000
/**
 * Uncounted checks before the distro parks as stuck: a day of the app running at 5-minute
 * spacing. Counted, not timed, so days with the app closed never park a distro on launch.
 */
export const WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_LIMIT =
  (24 * 60 * 60_000) / WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS
/** Uncounted checks after which offline projects come back: about 2.5 hours of the app running. */
export const WSL_MOVE_ORCHESTRATOR_UNCOUNTED_WAIT_HOLDS = 30
/**
 * Refusals that say nothing about this move: the window could not be asked for its panes, or an
 * earlier move of the distro is still finishing (desktop rewrite, retention, recovery).
 */
export const WSL_MOVE_WINDOW_UNAVAILABLE = 'wsl_move_window_unavailable'
const UNCOUNTED_FAILURES = new Set([WSL_MOVE_WINDOW_UNAVAILABLE, 'wsl_move_already_in_flight'])

/** The shortest a run of `retries` failures that paused nothing can have lasted. */
function leastBackoffMs(retries: number): number {
  const delays = WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
  return Array.from({ length: Math.max(0, retries - 1) }).reduce<number>(
    (total, _, index) => total + delays[Math.min(index, delays.length - 1)],
    0
  )
}

export function wslMoveBackoffOverADay(state: WslMoveOrchestratorState): boolean {
  return state.kind === 'backoff' && leastBackoffMs(state.retries ?? 0) >= 24 * 60 * 60_000
}

/** Something changed or was in the way during the pause: that passes, unlike a real failure. */
export function wslMoveOnlyChanged({
  reason,
  detail
}: {
  reason: string
  detail?: string
}): boolean {
  return (
    reason === 'wsl_move_scope_changed' ||
    reason === 'wsl_move_terminals_blocked' ||
    reason === 'wsl_move_already_in_flight' ||
    (reason === 'wsl_move_pause_failed' &&
      (detail === 'terminals-changed' || detail === WSL_MOVE_TERMINALS_STARTED_DETAIL))
  )
}

type Backoff = Extract<WslMoveOrchestratorState, { kind: 'backoff' }>
type Moving = Extract<WslMoveOrchestratorState, { kind: 'moving' }>

/** The move starting from `state`, keeping its failure counts for a failure to start. */
export function wslMoveMovingFrom(state: WslMoveOrchestratorState): Moving {
  const waits = state.kind === 'backoff' || state.kind === 'done' ? state.waits : undefined
  const retries = state.kind === 'backoff' ? state.retries : undefined
  return {
    kind: 'moving',
    ...(waits === undefined ? {} : { waits }),
    ...(retries === undefined ? {} : { retries })
  }
}

/** Uncounted waits so far, read through a move that was starting. */
function waitsOf(state: WslMoveOrchestratorState): number {
  const counted = state.kind === 'backoff' || state.kind === 'done' || state.kind === 'moving'
  return (counted ? state.waits : undefined) ?? 0
}

/** Waiting costs no attempt, but it is re-checked and capped, so a stuck move cannot hide. */
function uncountedWait(
  record: WslMoveOrchestratorRecord,
  reason: string,
  now: number
): WslMoveOrchestratorRecord {
  const { state } = record
  const waits = waitsOf(state) + 1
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

export function failedAttempt(
  record: WslMoveOrchestratorRecord,
  failure: {
    reason: string
    error?: string
    detail?: string
    openTerminals?: WslMoveOpenTerminals
    openTerminalsMore?: number
    undone?: true
  },
  now: number,
  appVersion: string,
  paused: boolean
): WslMoveOrchestratorRecord {
  const { reason, error, detail, openTerminals, openTerminalsMore } = failure
  const open = {
    ...(openTerminals ? { openTerminals } : {}),
    ...(openTerminalsMore ? { openTerminalsMore } : {})
  }
  const attempts = record.attempts + 1
  // Once the attempts are spent, each pause costs a day.
  if (
    UNCOUNTED_FAILURES.has(reason) &&
    !(paused && attempts > WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
  ) {
    return uncountedWait(record, reason, now)
  }
  const { state } = record
  // One retry, then the host waits for a newer build: from a backoff, or after a new version.
  const updateStillRequired =
    reason === 'wsl_move_host_update_required' &&
    ((state.kind === 'backoff' && state.reason === reason) ||
      (state.kind === 'parked' && state.reason === 'host-update-required'))
  if (updateStillRequired) {
    return withWslMoveOrchestratorState(
      record,
      { kind: 'parked', reason: 'host-update-required' },
      now,
      { appVersion }
    )
  }
  if (!paused) {
    const retries = (state.kind === 'backoff' || state.kind === 'moving' ? state.retries : 0) ?? 0
    const delay =
      WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS[
        Math.min(retries, WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS.length - 1)
      ]
    const next: Backoff = {
      kind: 'backoff',
      nextAttemptAt: now + delay,
      reason,
      retries: retries + 1,
      ...(error ? { error } : {}),
      ...(detail ? { detail } : {}),
      ...open
    }
    return withWslMoveOrchestratorState(record, next, now)
  }
  // In total: a new build does not start a fresh count (only a success or the user's Retry does).
  const counted = { attempts, appVersion }
  const isSpent = attempts >= WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS
  // The one more try of a distro given up is one pause, whatever stopped it: never once a day.
  if (isSpent && (record.oneMoreTryUsed || !wslMoveOnlyChanged(failure))) {
    return withWslMoveOrchestratorState(
      record,
      { kind: 'parked', reason: 'attempts-exhausted', ...open },
      now,
      { ...counted, oneMoreTryUsed: true }
    )
  }
  const delay = isSpent
    ? WSL_MOVE_ORCHESTRATOR_DAILY_RETRY_MS
    : attempts === 1 && failure.undone
      ? WSL_MOVE_ORCHESTRATOR_FIRST_UNDONE_RETRY_MS
      : WSL_MOVE_ORCHESTRATOR_BACKOFF_MS[attempts - 1]
  return withWslMoveOrchestratorState(
    record,
    {
      kind: 'backoff',
      nextAttemptAt: now + delay,
      reason,
      ...(detail ? { detail } : {}),
      ...open
    },
    now,
    counted
  )
}
