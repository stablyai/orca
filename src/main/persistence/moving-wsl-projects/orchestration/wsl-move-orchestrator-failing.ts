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

/** `excused`: a try that doesn't count, though it marks the record as one this build counts for. */
export function withWslMoveFailedTry(
  record: WslMoveOrchestratorRecord,
  excused: boolean,
  now: number
): WslMoveOrchestratorRecord {
  const { failing } = record
  if (excused) {
    return failing ? record : { ...record, failing: { tries: 0, since: now, last: now } }
  }
  return {
    ...record,
    failing: failing?.tries
      ? { tries: failing.tries + 1, since: failing.since, last: now }
      : { tries: 1, since: now, last: now }
  }
}

/**
 * Counts from zero. Never without a count beside a backoff: that reads as an older build's record.
 * `passed`: a check of everything left got through, so what the tries held for ends too.
 */
export function withoutWslMoveFailedTries(
  record: WslMoveOrchestratorRecord,
  now: number,
  passed = false
): WslMoveOrchestratorRecord {
  const { failing, state } = record
  const isReset = failing
    ? failing.tries === 0 && (!passed || failing.passed === true)
    : state.kind !== 'backoff'
  return isReset
    ? record
    : { ...record, failing: { tries: 0, since: now, last: now, ...(passed ? { passed } : {}) } }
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
