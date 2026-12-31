/**
 * The orchestrator's transitions for what happens outside a move step: the user's choices
 * (Retry, Not now, Don't ask again, a host Add or Remove), gone or replaced distro verdicts, and
 * startup settling.
 */
import type {
  WslMoveNewDistroProject,
  WslMoveNewHostFailure,
  WslMoveOrchestratorDeclineCause,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState,
  WslMoveOrchestratorUserAction
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { withUserAskSettled } from './wsl-move-orchestrator-record-compare'
import { withWslMoveUserAskDropped, withWslMoveUserAskLapsed } from './wsl-move-orchestrator-retake'
import {
  applyWslMoveNewDistroProjectsAction,
  withWslMoveNewDistroProjects
} from './wsl-move-orchestrator-new-distro-projects'
import {
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS,
  withWslMoveOrchestratorState
} from './wsl-move-orchestrator-transitions'
import {
  withoutWslMoveNeedsAttention,
  withoutWslMoveUsersPart,
  withWslMoveNotice,
  wslMoveNeedsAttention
} from './wsl-move-orchestrator-notice'
import { withoutWslMoveFailedTries } from './wsl-move-orchestrator-failing'
import { wslMoveOnlyChanged } from './wsl-move-orchestrator-failures'
import {
  wslMoveOrchestratorAnsweredState,
  wslMoveOrchestratorAnswerOf
} from '#shared/wsl-move/wsl-move-orchestrator-answer'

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

/** Whether a finished move's distro is still the one it moved into. */
export type WslMovedDistroVerdict =
  | 'present'
  /** Neither its name nor its recorded GUID is registered. */
  | 'gone'
  /** Its name is registered under another GUID: a reinstall, or a backup restored. */
  | 'replaced'
  /** The registry or host could not be read; nothing is concluded, and nothing moves. */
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
      return replaced(record, now)
    case 'present':
      // The very distro the projects moved into is back; a replacement waits for the user.
      return record.state.kind === 'distro-gone' ? freed(record, now) : record
    case 'unknown':
      return record
  }
}

/** The offer. The ask or wait was for the old distro, so neither is kept; a choice against moving is. */
function replaced(record: WslMoveOrchestratorRecord, now: number): WslMoveOrchestratorRecord {
  const { state } = record
  const isChoice =
    isDeclined(record) ||
    (state.kind === 'parked' && (state.reason === 'not-now' || state.stateLost === true))
  if (isChoice) {
    return record
  }
  const offer: WslMoveOrchestratorState = { kind: 'distro-replaced' }
  return keepingAnswer(withWslMoveUserAskDropped(record, now, offer), offer, now)
}

function isDeclined(record: WslMoveOrchestratorRecord): boolean {
  const { state } = record
  return (
    state.kind === 'parked' && (state.reason === 'declined' || state.reason === 'removal-pending')
  )
}

/**
 * The user's Move found nothing to re-take: the replaced distro's GUID stands for the finished
 * move, so the offer is not made again, and the projects its host lacks are named.
 */
export function applyWslMoveNewHostAccepted(
  record: WslMoveOrchestratorRecord,
  acceptedDistro: { migrationId: string; distroGuid: string },
  left: readonly WslMoveNewDistroProject[],
  state: WslMoveOrchestratorState,
  now: number
): WslMoveOrchestratorRecord {
  return {
    ...withWslMoveNewDistroProjects(keepingAnswer(record, state, now), left),
    acceptedDistro
  }
}

/** The user's Move dropped the newest moves to re-take them; the GUID stands for what is left. */
export function applyWslMoveNewHostReleased(
  record: WslMoveOrchestratorRecord,
  release: {
    distroGuid: string
    remaining: string | null
    left: WslMoveNewDistroProject[]
    automations: string[]
  },
  now: number
): WslMoveOrchestratorRecord {
  const { acceptedDistro: _previous, ...rest } = withWslMoveNewDistroProjects(record, release.left)
  const { distroGuid, remaining } = release
  const automations = [...new Set([...(record.retakeAutomations ?? []), ...release.automations])]
  return {
    ...rest,
    updatedAt: now,
    ...(remaining ? { acceptedDistro: { migrationId: remaining, distroGuid } } : {}),
    ...(automations.length > 0 ? { retakeAutomations: automations } : {})
  }
}

/**
 * A move the user started from a project's menu finished. A parked choice (Not now, a decline)
 * would keep the distro from being checked for replacement, so it becomes pending with the choice
 * as its answer: the prompt still honours it (a lapsed Not now asks again) and Stage 2 still never
 * moves the distro. A decline with no answer of its own (a release here, a host Remove) or a lost
 * choice is kept as Don't ask again. Every other state, and a pending host Remove, is left as it
 * is.
 */
export function applyWslMoveMenuMove(
  moved: WslMoveOrchestratorRecord,
  now: number,
  result: 'moved' | 'distro-replaced' = 'moved'
): WslMoveOrchestratorRecord {
  // Refused, so the row must show the offer that lets the user go on.
  if (result === 'distro-replaced') {
    return replaced(applyWslMoveMenuMove(moved, now), now)
  }
  // The user moved the distro's projects themselves: what Orca's own moves could not do is moot.
  const { lostMove: _settled, ...record } = withoutWslMoveUsersPart(
    withoutWslMoveNeedsAttention(moved)
  )
  const { state } = record
  const choice =
    state.kind === 'parked' &&
    state.reason !== 'removal-pending' &&
    (state.reason === 'not-now' || state.reason === 'declined' || state.stateLost === true)
  if (!choice) {
    return record
  }
  const answer = wslMoveOrchestratorAnswerOf(record) ?? { choice: 'not-asked' as const }
  return withWslMoveOrchestratorState(record, { kind: 'pending' }, now, { answer })
}

/** What the user's own finished move took. `all`: nothing is left that a move could take. */
export type WslMoveUsersFinished = { migrationId: string; all: boolean }

/** Orca's own failures end with it: the next launch would read them as a move that still fails. */
export function withWslMoveOwnFailuresOver(
  record: WslMoveOrchestratorRecord,
  { migrationId, all }: WslMoveUsersFinished,
  now: number
): WslMoveOrchestratorRecord {
  const { state } = record
  if (!all) {
    return withoutWslMoveFailedTries(record, now, 'part')
  }
  const cleared = {
    ...withoutWslMoveFailedTries(record, now, 'move'),
    attempts: 0,
    oneMoreTryUsed: undefined
  }
  const stopped =
    state.kind === 'backoff' ||
    state.kind === 'deferred' ||
    (state.kind === 'parked' &&
      state.reason !== 'removal-pending' &&
      state.reason !== 'finish-pending')
  return stopped
    ? withWslMoveOrchestratorState(cleared, { kind: 'done', migrationId }, now)
    : cleared
}

/** The user's Move could not use the new host: the offer stands, saying why when it is stopped. */
export function applyWslMoveNewHostRefused(
  record: WslMoveOrchestratorRecord,
  why: { unreachable: true } | { error: string } | { failed: WslMoveNewHostFailure } | null,
  now: number
): WslMoveOrchestratorRecord {
  return keepingAnswer(record, { kind: 'distro-replaced', ...why }, now)
}

/** The record after a user action. */
export function applyWslMoveUserAction(
  record: WslMoveOrchestratorRecord,
  action: WslMoveOrchestratorUserAction,
  now: number,
  appVersion: string,
  /** For `added-on-host`: the projects' kind:id keys. */
  keys: readonly string[] = []
): WslMoveOrchestratorRecord {
  if (action === 'remove-not-found' || action === 'added-on-host') {
    return applyWslMoveNewDistroProjectsAction(record, action, keys, now)
  }
  // Only the notice: it outlives every state, a move under way included.
  if (action === 'notice-seen') {
    const { notice: _seen, unlistedWorkspaces: _named, ...seen } = record
    return record.notice || record.unlistedWorkspaces ? { ...seen, updatedAt: now } : record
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
    oneMoreTryUsed: undefined,
    lostMove: undefined,
    appVersion,
    answer:
      record.state.kind === 'distro-replaced'
        ? (wslMoveOrchestratorAnswerOf(record) ?? null)
        : null,
    userAsked: true,
    userAskedAt: now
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

/**
 * An older build's backoff that already spent today's total of attempts (it counted per build,
 * up to more) is exhausted now: nothing re-arms it, and the user is told.
 */
function withOlderBackoffExhausted(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  const { state } = record
  if (state.kind !== 'backoff' || record.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS) {
    return record
  }
  // Tried once a day. A daily try that paused nothing has its own count.
  if (wslMoveOnlyChanged(state) || (state.retries ?? state.waits) !== undefined) {
    return record
  }
  return wslMoveGivenUp(record, now)
}

/** Given up without another try; the user is told unless they asked for the move. */
export function wslMoveGivenUp(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  const parked = withWslMoveOrchestratorState(
    record,
    { kind: 'parked', reason: 'attempts-exhausted' },
    now
  )
  return withWslMoveNotice(parked, record.userAsked ? null : wslMoveNeedsAttention(record, parked))
}

/** A record read at startup, made true to what survived the last process. */
export function settleWslMoveOrchestratorRecord(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  // The driver's own startup recovery resumes or resets the journal; the next trigger previews.
  // A finish left for this start ran in the startup pass before the window opened.
  const resumed =
    record.state.kind === 'moving' ||
    (record.state.kind === 'parked' && record.state.reason === 'finish-pending')
  const settled = resumed
    ? withWslMoveOrchestratorState(
        record,
        { kind: 'pending' },
        now,
        record.state.kind === 'moving' && record.oneMoreTryUsed ? { oneMoreTryUsed: 'cut-off' } : {}
      )
    : withOlderBackoffExhausted(record, now)
  // Whatever stopped waiting (or an ask a week old) carries no ask or held automations on.
  return withWslMoveUserAskLapsed(withUserAskSettled(settled), now)
}
