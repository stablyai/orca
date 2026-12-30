/** A distro's move that fails again and again without ever parking, counted across states and restarts. */
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS } from './wsl-move-orchestrator-failures'

/** The distro was stopped or is gone, or the user ended it: says nothing of the next try. */
const HOST_NOT_AT_FAULT: ReadonlySet<WslHostFailureReason> = new Set([
  'distro_stopped',
  'distro_missing',
  'interrupted',
  'switched_off',
  'no_host'
])

export function wslHostNotAtFault(reason: WslHostFailureReason | undefined): boolean {
  return reason !== undefined && HOST_NOT_AT_FAULT.has(reason)
}

const LADDER = WSL_MOVE_ORCHESTRATOR_UNPAUSED_RETRY_MS
/** The time the failures before the longest delay take at least. */
const LADDER_CLIMB_MS = LADDER.slice(0, -1).reduce((total, delay) => total + delay, 0)

const DAY_MS = 24 * 60 * 60_000

/** Whether no start of a move is among the failed tries; an older build doesn't say. */
export function wslMoveOnlyChecksFailed({
  failing
}: Pick<WslMoveOrchestratorRecord, 'failing'>): boolean {
  return failing?.checks === true || failing?.hostSetup === true
}

/**
 * `excused`: a try that doesn't count, though it marks the record as one this build counts for.
 * `check`: it failed before the start of a move.
 */
export function withWslMoveFailedTry(
  record: WslMoveOrchestratorRecord,
  excused: boolean,
  now: number,
  check = false
): WslMoveOrchestratorRecord {
  const { failing } = record
  if (excused) {
    return failing ? record : { ...record, failing: { tries: 0, since: now, last: now } }
  }
  const again = failing?.tries ? failing : undefined
  const checks = check && (!again || wslMoveOnlyChecksFailed(record))
  return {
    ...record,
    failing: {
      tries: (again?.tries ?? 0) + 1,
      since: again?.since ?? now,
      last: now,
      ...(checks ? { checks } : {})
    }
  }
}

/** `answer`: from the host only. `check` and `move`: of everything left; `part`: a move of some of it. */
export type WslMoveThrough = 'answer' | 'check' | 'part' | 'move'

/**
 * Counts from zero. Never without a count beside a backoff: that reads as an older build's record.
 * A failed start proves more than a check can, so only a move that got through ends its count.
 */
export function withoutWslMoveFailedTries(
  record: WslMoveOrchestratorRecord,
  now: number,
  through: WslMoveThrough
): WslMoveOrchestratorRecord {
  const { failing, state } = record
  const passed = through === 'check' || through === 'move' ? through : undefined
  if (failing?.tries) {
    const moved = through === 'move' || through === 'part'
    if (!moved && !wslMoveOnlyChecksFailed(record)) {
      return record
    }
  } else if (
    failing
      ? !passed || failing.passed === passed || failing.passed === 'move'
      : state.kind !== 'backoff'
  ) {
    return record
  }
  return {
    ...record,
    failing: { tries: 0, since: now, last: now, ...(passed ? { passed } : {}) }
  }
}

/** The waits reached their longest step. The time counts too: the user's own tries come quickly. */
export function wslMoveKeepsFailing({
  failing,
  state
}: Pick<WslMoveOrchestratorRecord, 'failing' | 'state'>): boolean {
  if (!failing) {
    // An older build's record has only its backoff.
    return state.kind === 'backoff' && (state.retries ?? 0) >= LADDER.length
  }
  const lasted = failing.last - failing.since
  return (
    (failing.tries >= LADDER.length && lasted >= LADDER_CLIMB_MS) ||
    // A distro that seldom runs is tried too seldom to climb.
    (failing.tries >= 2 && lasted >= DAY_MS)
  )
}
