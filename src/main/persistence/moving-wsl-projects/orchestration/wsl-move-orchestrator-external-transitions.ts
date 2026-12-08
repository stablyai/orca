/**
 * The orchestrator's transitions for what happens outside a move step: the user's choices
 * (Retry, Not now, Don't ask again, a host Add or Remove), R38 distro verdicts, and startup settling.
 */
import type {
  WslMoveNotFoundProject,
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
  /** Only its name is registered, under a new GUID: a reinstall, or a backup restored. */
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
      // A decline is the user's; the distro going and coming back must not undo it.
      return isDeclined(record) ? record : keepingAnswer(record, { kind: 'distro-gone' }, now)
    case 'replaced':
      return SETTLED_KINDS.has(record.state.kind)
        ? keepingAnswer(record, { kind: 'distro-replaced' }, now)
        : record
    case 'present':
      // The very distro the projects moved into is back; a replacement waits for the user.
      return record.state.kind === 'distro-gone' ? freed(record, now) : record
    case 'unknown':
      return record
  }
}

// No move in flight and no choice of the user's to keep: a new GUID can be offered.
const SETTLED_KINDS = new Set<WslMoveOrchestratorState['kind']>([
  'idle',
  'pending',
  'done',
  'distro-gone',
  'distro-replaced'
])

function isDeclined(record: WslMoveOrchestratorRecord): boolean {
  const { state } = record
  return (
    state.kind === 'parked' && (state.reason === 'declined' || state.reason === 'removal-pending')
  )
}

const notFoundKey = (project: WslMoveNotFoundProject): string => `${project.kind}:${project.id}`

/** The moved projects a replaced distro lacked, in place of those named before; a removal stays. */
function withNotFound(
  record: WslMoveOrchestratorRecord,
  notFound: readonly WslMoveNotFoundProject[]
): WslMoveOrchestratorRecord {
  const { notFoundInNewDistro: previous, ...rest } = record
  const removed = new Set(
    previous?.projects.filter((project) => project.removed).map(notFoundKey) ?? []
  )
  const projects = notFound.map((project) =>
    removed.has(notFoundKey(project)) ? { ...project, removed: true as const } : project
  )
  return projects.length > 0 ? { ...rest, notFoundInNewDistro: { projects } } : rest
}

/**
 * The user's Move found nothing to re-take: the replaced distro's GUID stands for the finished
 * move, so the offer is not made again, and what it has neither on its host nor as a folder is named.
 */
export function applyWslMoveNewHostAccepted(
  record: WslMoveOrchestratorRecord,
  finished: { migrationId: string },
  distroGuid: string,
  notFound: readonly WslMoveNotFoundProject[],
  now: number
): WslMoveOrchestratorRecord {
  const { migrationId } = finished
  return {
    ...withNotFound(keepingAnswer(record, { kind: 'done', migrationId }, now), notFound),
    acceptedDistro: { migrationId, distroGuid }
  }
}

/** The user's Move dropped the newest moves to re-take them; the GUID stands for what is left. */
export function applyWslMoveNewHostReleased(
  record: WslMoveOrchestratorRecord,
  release: { distroGuid: string; remaining: string | null; notFound: WslMoveNotFoundProject[] },
  now: number
): WslMoveOrchestratorRecord {
  const { acceptedDistro: _previous, ...rest } = withNotFound(record, release.notFound)
  const { distroGuid, remaining } = release
  return {
    ...rest,
    updatedAt: now,
    ...(remaining ? { acceptedDistro: { migrationId: remaining, distroGuid } } : {})
  }
}

/**
 * A move the user started from a project's menu finished: R38 checks its distro from now on. A
 * decline with no answer of its own (a release here, a host Remove) is kept as Don't ask again,
 * so Stage 2 still never moves the distro's other projects. A pending host Remove is left alone.
 */
export function applyWslMoveUserMoveCommitted(
  record: WslMoveOrchestratorRecord,
  migrationId: string,
  now: number
): WslMoveOrchestratorRecord {
  const { state } = record
  if (state.kind === 'moving' || (state.kind === 'parked' && state.reason === 'removal-pending')) {
    return record
  }
  const answer =
    wslMoveOrchestratorAnswerOf(record) ??
    (isDeclined(record) ? { choice: 'not-asked' as const } : undefined)
  return withWslMoveOrchestratorState(
    record,
    { kind: 'done', migrationId },
    now,
    answer ? { answer } : {}
  )
}

/** The user's Move could not use the new host: the offer stands, saying why when it is stopped. */
export function applyWslMoveNewHostRefused(
  record: WslMoveOrchestratorRecord,
  why: { unreachable: true } | { error: string } | null,
  now: number
): WslMoveOrchestratorRecord {
  return keepingAnswer(record, { kind: 'distro-replaced', ...why }, now)
}

/** The record after a user action. */
export function applyWslMoveUserAction(
  record: WslMoveOrchestratorRecord,
  action: WslMoveOrchestratorUserAction,
  now: number,
  appVersion: string
): WslMoveOrchestratorRecord {
  if (action === 'remove-not-found') {
    const projects = record.notFoundInNewDistro?.projects ?? []
    return projects.some((project) => !project.removed)
      ? {
          ...record,
          notFoundInNewDistro: {
            projects: projects.map((project) => ({ ...project, removed: true as const }))
          },
          updatedAt: now
        }
      : record
  }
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
  // Retry is the user's own Move: it asks for this move and takes the answer back. A Move to a
  // replaced distro's host keeps the answer until a move really starts: it may find nothing to move.
  return withWslMoveOrchestratorState(record, { kind: 'pending' }, now, {
    attempts: 0,
    appVersion,
    answer:
      record.state.kind === 'distro-replaced'
        ? (wslMoveOrchestratorAnswerOf(record) ?? null)
        : null,
    userAsked: true
  })
}

/** "Don't ask again" outlives every later event; only the user's Move or Retry clears it. */
function notAsked(record: WslMoveOrchestratorRecord): boolean {
  return wslMoveOrchestratorAnswerOf(record)?.choice === 'not-asked'
}

/** A Remove or Don't ask again (or an older build's release here): nothing moves the distro until Retry. */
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

/** The user added the host themselves: a Remove (or older release) decline is taken back, not "Don't ask again". */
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
  // An older build's Restore released the move before the app quit: the user brought it back.
  return record.state.kind === 'distro-replaced' && !hasFinishedMove
    ? applyWslMoveReleasedByUser(record, now, 'released-here')
    : record
}
