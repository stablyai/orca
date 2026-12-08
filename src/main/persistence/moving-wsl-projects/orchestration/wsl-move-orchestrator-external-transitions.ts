/**
 * The orchestrator's transitions for what happens outside a move step: the user's choices
 * (Retry, Not now, a release, a host Add or Remove), R38 distro verdicts, and startup settling.
 */
import type { WslMoveUseLocallyResult } from '../../../../shared/wsl-move/wsl-moved-project'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import type {
  WslMoveOrchestratorDeclineCause,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState,
  WslMoveOrchestratorUserAction
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS,
  withWslMoveOrchestratorState
} from './wsl-move-orchestrator-transitions'
import {
  wslMoveOrchestratorAnsweredState,
  wslMoveOrchestratorAnswerOf
} from '../../../../shared/wsl-move/wsl-move-orchestrator-answer'

/** The record in a new state, carrying the user's prompt answer (also one only its state held). */
function keepingAnswer(
  record: WslMoveOrchestratorRecord,
  state: WslMoveOrchestratorState,
  now: number
): WslMoveOrchestratorRecord {
  const answer = wslMoveOrchestratorAnswerOf(record)
  return withWslMoveOrchestratorState(record, state, now, answer ? { answer } : {})
}

/** Where an event would free the distro: back to the user's answer if they gave one. */
function freed(record: WslMoveOrchestratorRecord, now: number): WslMoveOrchestratorRecord {
  const answered = wslMoveOrchestratorAnsweredState(wslMoveOrchestratorAnswerOf(record))
  return keepingAnswer(record, answered ?? { kind: 'pending' }, now)
}

/** Whether a finished move's distro is still the one it moved into (R38). */
export type WslMovedDistroVerdict =
  | 'present'
  /** Neither its name nor its recorded GUID is registered. */
  | 'gone'
  /** The host lists none of the moved projects (needs the host-catalog check). */
  | 'replaced'
  /** The registry or host could not be read, or only the GUID differs; nothing is concluded. */
  | 'unknown'

export function applyWslMovedDistroVerdict(
  record: WslMoveOrchestratorRecord,
  verdict: WslMovedDistroVerdict,
  now: number
): WslMoveOrchestratorRecord {
  switch (verdict) {
    case 'gone':
      return keepingAnswer(record, { kind: 'distro-gone' }, now)
    case 'replaced':
      return keepingAnswer(record, { kind: 'restore-offered' }, now)
    case 'present':
      // A distro registered again, or whose host still has the projects, is back.
      return record.state.kind === 'distro-gone' || record.state.kind === 'restore-offered'
        ? freed(record, now)
        : record
    case 'unknown':
      return record
  }
}

/** The record after a user action; `restore` applies only once the release succeeded. */
export function applyWslMoveUserAction(
  record: WslMoveOrchestratorRecord,
  action: WslMoveOrchestratorUserAction,
  now: number,
  appVersion: string
): WslMoveOrchestratorRecord {
  if (record.state.kind === 'moving') {
    return record
  }
  if (action === 'not-now') {
    if (notAsked(record)) {
      return record
    }
    const until = now + WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS
    return withWslMoveOrchestratorState(record, { kind: 'parked', reason: 'not-now', until }, now, {
      answer: { choice: 'not-now', until }
    })
  }
  if (action === 'decline') {
    return applyWslMoveReleasedByUser(record, now, 'not-asked')
  }
  // Restore keeps the answer; Retry is the user's own Move, which takes it back. Only Retry asks
  // for a move: after a Restore, the next move is the orchestrator's own.
  return withWslMoveOrchestratorState(record, { kind: 'pending' }, now, {
    attempts: 0,
    appVersion,
    answer: action === 'retry' ? null : (wslMoveOrchestratorAnswerOf(record) ?? null),
    ...(action === 'retry' ? { userAsked: true as const } : {})
  })
}

/** "Don't ask again" outlives every later event; only the user's Move or Retry clears it. */
function notAsked(record: WslMoveOrchestratorRecord): boolean {
  return wslMoveOrchestratorAnswerOf(record)?.choice === 'not-asked'
}

/** "Use on this computer again" is the user saying no: nothing moves the distro until Retry. */
export function applyWslMoveReleasedByUser(
  record: WslMoveOrchestratorRecord,
  now: number,
  cause: WslMoveOrchestratorDeclineCause
): WslMoveOrchestratorRecord {
  const kept = notAsked(record) ? 'not-asked' : cause
  const state: WslMoveOrchestratorState = { kind: 'parked', reason: 'declined', cause: kept }
  return kept === 'not-asked'
    ? withWslMoveOrchestratorState(record, state, now, { answer: { choice: 'not-asked' } })
    : keepingAnswer(record, state, now)
}

/** A user's decline or Not now is never pruned; a `stateLost` hold is Orca's guess, not theirs. */
export function recordsUserChoice(record: WslMoveOrchestratorRecord): boolean {
  const { state } = record
  if (state.kind === 'parked' && state.stateLost === true) {
    return false
  }
  return (
    wslMoveOrchestratorAnswerOf(record) !== undefined ||
    (state.kind === 'parked' &&
      (state.reason === 'declined' || state.reason === 'not-now' || state.cause === 'not-asked'))
  )
}

/** R38 Restore, step one; a throwing port reads as a failed release, never an unhandled one. */
export async function releaseWslMoveForRestore(
  ports: Pick<WslMoveOrchestratorPorts, 'releaseFinishedMove'>,
  distro: string,
  unsavedWorkspaceIds: readonly string[]
): Promise<WslMoveUseLocallyResult> {
  try {
    return await ports.releaseFinishedMove(distro, unsavedWorkspaceIds)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'restore_failed'
    return { released: false, reason: 'failed', detail }
  }
}

/** The user added the host themselves: a Remove or release decline is taken back, not "Don't ask again". */
export function applyWslMoveHostAddedByUser(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  return record.state.kind === 'parked' && record.state.reason === 'declined' && !notAsked(record)
    ? freed(record, now)
    : record
}

/** A host whose Remove is unfinished is the user's to settle; park the distro until they act. */
export function applyWslMoveHostRemovalPending(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  return keepingAnswer(
    record,
    notAsked(record)
      ? { kind: 'parked', reason: 'removal-pending', cause: 'not-asked' }
      : { kind: 'parked', reason: 'removal-pending' },
    now
  )
}

/** The pending Remove settled: a kept host resumes, a removed one stays the user's decline. */
export function applyWslMoveHostRemovalSettled(
  record: WslMoveOrchestratorRecord,
  hostKept: boolean,
  now: number
): WslMoveOrchestratorRecord {
  if (notAsked(record) || hostKept) {
    return freed(record, now)
  }
  return keepingAnswer(record, { kind: 'parked', reason: 'declined', cause: 'removed' }, now)
}

/** A record read at startup, made true to what survived the last process. */
export function settleWslMoveOrchestratorRecord(
  record: WslMoveOrchestratorRecord,
  now: number,
  hasFinishedMove: boolean
): WslMoveOrchestratorRecord {
  // The driver's own startup recovery resumes or resets the journal; the next trigger previews.
  // A finish left for this start ran in the startup pass before the window opened.
  if (
    record.state.kind === 'moving' ||
    (record.state.kind === 'parked' && record.state.reason === 'finish-pending')
  ) {
    return withWslMoveOrchestratorState(record, { kind: 'pending' }, now)
  }
  // A Restore that released the move before the app quit has nothing left to restore.
  return record.state.kind === 'restore-offered' && !hasFinishedMove
    ? withWslMoveOrchestratorState(record, { kind: 'pending' }, now)
    : record
}
