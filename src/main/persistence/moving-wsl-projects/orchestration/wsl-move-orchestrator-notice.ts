/**
 * The notice of what Orca's own moves (Stage 2) did while the user was away: what moved, or that
 * it stopped for good and needs them. Kept on the record apart from its state, until dismissed.
 */
import type {
  WslMoveNoticeSkipped,
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger,
  WslMoveOrchestratorUserAction
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { WSL_MOVE_NOTICE_SKIPPED_MAX } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '#shared/wsl-move/wsl-move-orchestrator-notice'
import type { WslMoveOutcome } from './wsl-move-orchestrator-outcome'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { parkedNeedsAttention } from './wsl-move-orchestrator-park'
import { wslMoveOrchestratorAnswerOf } from '#shared/wsl-move/wsl-move-orchestrator-answer'
import {
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  wslMoveBackoffOverADay
} from './wsl-move-orchestrator-failures'

/** `next` with the notice Orca's own move earned; the user's own move tells them in its dialog. */
export function withWslMoveOwnMoveNotice(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  outcome: WslMoveOutcome,
  context: { trigger: WslMoveOrchestratorTrigger }
): WslMoveOrchestratorRecord {
  if (context.trigger === 'user' || record.userAsked) {
    // The user's own move got through: what Orca's own moves could not do is moot.
    if (outcome.next === 'done' || outcome.next === 'waiting') {
      const settled = withoutWslMoveUsersPart(withoutWslMoveNeedsAttention(next))
      // Their Retry has no dialog to say that some projects are left.
      const { migrationId, later } = outcome
      const pending = outcome.next === 'waiting' ? { pending: true as const } : {}
      return later
        ? withWslMoveNotice(settled, {
            kind: 'moved',
            migrationId,
            later,
            byUser: true,
            ...pending
          })
        : settled
    }
    if (outcome.next === 'idle') {
      // Their Retry or Check again has no dialog: what stays is told now, whatever was told before.
      // They just acted, so it may replace an unread needs-attention notice (as done/waiting clear it).
      const notice = leftBehindNotice(outcome)
      return notice ? withWslMoveNotice(withoutWslMoveNeedsAttention(next), notice) : next
    }
    // A forever-park the user's own move reached: their dialog said why, so it is marked told,
    // and the stored-park notice never later reads it as Orca's own.
    const { state } = next
    return state.kind === 'parked' &&
      parkedNeedsAttention(state, next.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
      ? { ...next, toldOf: state.reason }
      : next
  }
  const earned = earnedNotice(record, next, outcome)
  const told = withWslMoveNotice(next, earned)
  // A list that only shrank is not told; the mark follows it, so a repo that comes back is new.
  // A settled run with no conflicts left clears it, so a conflict that returns later is told.
  return !earned && outcome.next === 'idle' && outcome.settled
    ? withSkippedSeen(told, outcome)
    : told
}

/** Added to those of an earlier move the user has not dismissed. */
export function withWslMoveUnlistedWorkspaces(
  record: WslMoveOrchestratorRecord,
  found: readonly string[]
): WslMoveOrchestratorRecord {
  const earlier = record.unlistedWorkspaces
  const names = [...(earlier?.names ?? []), ...found]
  const more = (earlier?.more ?? 0) + Math.max(0, names.length - WSL_MOVE_NOTICE_SKIPPED_MAX)
  return {
    ...record,
    unlistedWorkspaces: {
      names: names.slice(0, WSL_MOVE_NOTICE_SKIPPED_MAX),
      ...(more > 0 ? { more } : {})
    }
  }
}

/** The left-behind notice for an idle outcome's list, or null when it listed nothing. */
function leftBehindNotice(outcome: {
  skipped?: WslMoveNoticeSkipped[]
  skippedMore?: number
}): WslMoveOrchestratorNotice | null {
  const { skipped, skippedMore } = outcome
  return skipped?.length
    ? { kind: 'left-behind', skipped, ...(skippedMore ? { skippedMore } : {}) }
    : null
}

/** Whether a list holds a repo the user was not last shown, or more past the cap than then. */
function hasNewSkipped(
  record: WslMoveOrchestratorRecord,
  { skipped, skippedMore }: { skipped?: WslMoveNoticeSkipped[]; skippedMore?: number }
): boolean {
  const told = record.toldSkipped
  if (!told) {
    return Boolean(skipped?.length)
  }
  const ids = new Set(told.ids)
  return (skipped ?? []).some(({ id }) => !ids.has(id)) || (skippedMore ?? 0) > (told.more ?? 0)
}

/**
 * `record` showing `notice`; a needs-attention one also records the park it told of. A list is
 * marked told once its notice is stored to show (a pending one, once its move is confirmed). One
 * that replaces a listing notice drops the mark: the window may never have shown that list, so a
 * later run may tell it again rather than never.
 */
export function withWslMoveNotice(
  record: WslMoveOrchestratorRecord,
  notice: WslMoveOrchestratorNotice | null
): WslMoveOrchestratorRecord {
  if (!notice) {
    return record
  }
  if (notice.kind === 'left-behind' && record.notice && record.notice.kind !== 'left-behind') {
    return withLeftBehindKept(record, record.notice, notice)
  }
  const replaced = record.notice?.kind !== 'needs-attention' && record.notice?.skipped?.length
  const kept = replaced ? withSkippedSeen(record, {}) : record
  if (notice.kind === 'needs-attention') {
    return { ...kept, notice, toldOf: notice.reason }
  }
  return notice.kind === 'moved' && notice.pending
    ? { ...kept, notice }
    : withSkippedSeen({ ...kept, notice }, notice)
}

/**
 * A left-behind list never replaces an unread notice. A moved one keeps its news and takes the
 * newer list; a needs-attention one stays as it is, and the list (not marked told) waits for a
 * later run.
 */
function withLeftBehindKept(
  record: WslMoveOrchestratorRecord,
  unread: Exclude<WslMoveOrchestratorNotice, { kind: 'left-behind' }>,
  list: Extract<WslMoveOrchestratorNotice, { kind: 'left-behind' }>
): WslMoveOrchestratorRecord {
  if (unread.kind !== 'moved') {
    return record
  }
  const { skippedMore: _older, ...moved } = unread
  const notice = {
    ...moved,
    skipped: list.skipped,
    ...(list.skippedMore ? { skippedMore: list.skippedMore } : {})
  }
  return notice.pending ? { ...record, notice } : withSkippedSeen({ ...record, notice }, notice)
}

/** `record` marking a list as what the user was last shown; none listed clears the mark. */
export function withSkippedSeen(
  record: WslMoveOrchestratorRecord,
  { skipped, skippedMore }: { skipped?: WslMoveNoticeSkipped[]; skippedMore?: number }
): WslMoveOrchestratorRecord {
  if (skipped?.length) {
    // Sorted, so the same list in another order is the same mark (and no new save).
    const ids = skipped.map(({ id }) => id).sort()
    return { ...record, toldSkipped: { ids, ...(skippedMore ? { more: skippedMore } : {}) } }
  }
  const { toldSkipped: _cleared, ...rest } = record
  return record.toldSkipped ? rest : record
}

/**
 * A park no build leaves that an older build stored, or one parked before builds told of it: the
 * user hears of it once, from the first step Stage 2 runs for the distro (the caller checks the
 * policy). Only a park Orca's own attempts could have caused: attempts exhausted, or attempts spent
 * (the user's Retry resets them, and parks their own move reaches are marked `toldOf`). Once
 * dismissed, `toldOf` keeps it from coming back.
 */
export function withWslMoveStoredParkTold(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  const { state } = record
  if (
    state.kind !== 'parked' ||
    record.notice ||
    record.toldOf === state.reason ||
    record.userAsked ||
    (state.reason !== 'attempts-exhausted' && record.attempts === 0) ||
    wslMoveOrchestratorAnswerOf(record) ||
    !parkedNeedsAttention(state, record.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
  ) {
    return record
  }
  return withWslMoveNotice(record, { kind: 'needs-attention', reason: state.reason })
}

export function withoutWslMoveNeedsAttention(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  if (record.notice?.kind !== 'needs-attention') {
    return record
  }
  const { notice: _notice, ...rest } = record
  return rest
}

/** A newer move of the user's own says anew what is left. */
export function withoutWslMoveUsersPart(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  const { notice, ...rest } = record
  return notice?.kind === 'moved' && notice.byUser ? rest : record
}

function earnedNotice(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  outcome: WslMoveOutcome
): WslMoveOrchestratorNotice | null {
  if (outcome.next === 'done' || outcome.next === 'waiting') {
    const { migrationId, later, skipped, skippedMore } = outcome
    return {
      kind: 'moved',
      migrationId,
      ...(outcome.next === 'waiting' ? { pending: true as const } : {}),
      ...(later ? { later } : {}),
      ...(skipped ? { skipped } : {}),
      ...(skippedMore ? { skippedMore } : {})
    }
  }
  if (outcome.next === 'idle') {
    // Nothing it could move, only projects that stay: told when a repo is new to the list.
    return hasNewSkipped(record, outcome) ? leftBehindNotice(outcome) : null
  }
  return wslMoveNeedsAttention(record, next)
}

/** A park no retry or build leaves, reached just now. */
export function wslMoveNeedsAttention(
  before: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord
): WslMoveOrchestratorNotice | null {
  const { state } = next
  if (
    state.kind !== 'parked' ||
    !parkedNeedsAttention(state, next.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
  ) {
    return null
  }
  const already =
    before.state.kind === 'parked' &&
    before.state.reason === state.reason &&
    parkedNeedsAttention(before.state, before.attempts < WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS)
  return already ? null : { kind: 'needs-attention', reason: state.reason }
}

/**
 * A committed record's telemetry: a row per new state or attempt (so a backoff series shows each
 * failure), and one when a notice becomes visible (the user's dismissal reports itself).
 */
export function trackWslMoveCommit(
  ports: Pick<WslMoveOrchestratorPorts, 'track'>,
  trigger: WslMoveOrchestratorTrigger,
  previous: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord,
  cause: Parameters<WslMoveOrchestratorPorts['track']>[2],
  /** Distros whose day-long backoff this run already reported. */
  toldOverADay: Set<string>
): void {
  if (previous?.state.kind !== next.state.kind || previous.attempts !== next.attempts) {
    ports.track(trigger, next, cause)
  } else if (cause && next.state.kind === 'parked' && previous?.appVersion !== next.appVersion) {
    // A new build's one retry, refused again: without a row nothing says what still stops it.
    ports.track(trigger, next, cause, { kind: 'still-parked' })
  }
  if (wslMoveBackoffOverADay(next.state)) {
    // Why cause: a dismissal also commits; the row waits for the failure that has a reason.
    if (cause && !toldOverADay.has(next.distro)) {
      toldOverADay.add(next.distro)
      ports.track(trigger, next, cause, { kind: 'backoff-over-a-day' })
    }
  } else if (next.state.kind !== 'moving') {
    toldOverADay.delete(next.distro)
  }
  const before = wslMoveVisibleNotice(previous)
  const after = wslMoveVisibleNotice(next)
  if (after && JSON.stringify(before) !== JSON.stringify(after)) {
    ports.track(trigger, next, undefined, { kind: 'notice-shown' })
  }
}

/** One row when the user dismisses a notice; a move that clears one is not their seeing it. */
export function trackWslMoveSeen(
  ports: Pick<WslMoveOrchestratorPorts, 'track'>,
  action: WslMoveOrchestratorUserAction,
  before: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord
): void {
  if (action === 'notice-seen' && before.notice) {
    ports.track('user', next, undefined, { kind: 'notice-seen' })
  }
}
