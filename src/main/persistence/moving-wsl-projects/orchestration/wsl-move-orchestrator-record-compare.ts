/**
 * Record comparison, and the user's Retry kept on the record while its move is on the way (for its
 * telemetry initiator), which the comparison has to see.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'

const IN_FLIGHT = new Set<WslMoveOrchestratorState['kind']>([
  'pending',
  'deferred',
  'moving',
  'waiting-for-host',
  'backoff'
])

/**
 * Any end or choice settles the ask (a later move is the orchestrator's own) and the re-take's
 * wait: its automations are no longer held for a move that is not on the way. A park the ask
 * reached stays the user's: marked told, no later step tells of it as Orca's own.
 */
export function withUserAskSettled(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  if (isWslMoveInFlight(record)) {
    return record
  }
  const { state } = record
  const settled = withoutUserAsk(withoutRetake(record))
  return record.userAsked && state.kind === 'parked' && !record.notice
    ? { ...settled, toldOf: state.reason }
    : settled
}

export function withoutUserAsk(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  const { userAsked: _asked, userAskedAt: _at, ...rest } = record
  return record.userAsked || record.userAskedAt !== undefined ? rest : record
}

export function isWslMoveInFlight(record: WslMoveOrchestratorRecord): boolean {
  return IN_FLIGHT.has(record.state.kind)
}

export function withoutRetake(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  const { retakeAutomations: _held, ...rest } = record
  return record.retakeAutomations ? rest : record
}

/** Records that differ only in when they were written are the same decision. */
export function sameWslMoveOrchestratorRecord(
  a: WslMoveOrchestratorRecord | undefined,
  b: WslMoveOrchestratorRecord
): boolean {
  return (
    a !== undefined &&
    a.attempts === b.attempts &&
    a.oneMoreTryUsed === b.oneMoreTryUsed &&
    a.lostMove === b.lostMove &&
    a.appVersion === b.appVersion &&
    JSON.stringify(a.failing) === JSON.stringify(b.failing) &&
    a.userAsked === b.userAsked &&
    a.userAskedAt === b.userAskedAt &&
    JSON.stringify(a.acceptedDistro) === JSON.stringify(b.acceptedDistro) &&
    JSON.stringify(a.newDistroProjects) === JSON.stringify(b.newDistroProjects) &&
    JSON.stringify(a.retakeAutomations) === JSON.stringify(b.retakeAutomations) &&
    JSON.stringify(a.notice) === JSON.stringify(b.notice) &&
    JSON.stringify(a.unlistedWorkspaces) === JSON.stringify(b.unlistedWorkspaces) &&
    a.toldOf === b.toldOf &&
    JSON.stringify(a.toldSkipped) === JSON.stringify(b.toldSkipped) &&
    // A Retry that only clears the answer is a change: the answer gates automatic moves.
    JSON.stringify(a.answer) === JSON.stringify(b.answer) &&
    JSON.stringify(a.state) === JSON.stringify(b.state)
  )
}

/**
 * Whether the stored record is no longer the one a step saw. The user's Remove or Add on host only
 * marks the named projects, and a dismissed notice only the notice, which a step neither reads nor
 * owns: no reason to drop its result.
 */
export function wslMoveStepRecordChanged(
  current: WslMoveOrchestratorRecord,
  seen: WslMoveOrchestratorRecord
): boolean {
  if (current === seen) {
    return false
  }
  const {
    newDistroProjects: _current,
    notice: _currentNotice,
    unlistedWorkspaces: _currentUnlisted,
    toldOf: _currentTold,
    toldSkipped: _currentSkipped,
    ...stepCurrent
  } = current
  const {
    newDistroProjects: _seen,
    notice: _seenNotice,
    unlistedWorkspaces: _seenUnlisted,
    toldOf: _seenTold,
    toldSkipped: _seenSkipped,
    ...stepSeen
  } = seen
  return !sameWslMoveOrchestratorRecord(stepCurrent, stepSeen)
}
