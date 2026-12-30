/**
 * The user's own move and a replaced distro's re-take, as a record carries them between steps:
 * the ask lapses after a week, and a re-take's automations are never left off without a move.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslMoveOrchestratorAnsweredState,
  wslMoveOrchestratorAnswerOf
} from '#shared/wsl-move/wsl-move-orchestrator-answer'
import {
  isWslMoveInFlight,
  withoutRetake,
  withoutUserAsk
} from './wsl-move-orchestrator-record-compare'
import { withWslMoveOrchestratorState, wslMoveIsWaiting } from './wsl-move-orchestrator-transitions'
import { withSkippedSeen } from './wsl-move-orchestrator-notice'
import { withWslMoveNewDistroProjects } from './wsl-move-orchestrator-new-distro-projects'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

export const WSL_MOVE_USER_ASK_LAPSE_MS = 7 * 24 * 60 * 60_000

/** The record with a week-old (or undated) ask dropped, so Stage 2's gate applies again. */
export function withWslMoveUserAskLapsed(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  const at = record.userAsked ? record.userAskedAt : undefined
  if (at !== undefined && now - at < WSL_MOVE_USER_ASK_LAPSE_MS) {
    return record
  }
  return record.userAsked || record.userAskedAt !== undefined
    ? withWslMoveUserAskDropped(record, now)
    : record
}

/**
 * The user's ask dropped. A move still on the way for it settles too: with Stage 2 off nothing
 * would resume it, so it goes where an unasked record waits (the user's answer, or the prompt, or
 * `settled`) and its held automations are released to turn back on.
 */
export function withWslMoveUserAskDropped(
  record: WslMoveOrchestratorRecord,
  now: number,
  settled?: WslMoveOrchestratorState
): WslMoveOrchestratorRecord {
  if (!isWslMoveInFlight(record)) {
    return withoutUserAsk(record)
  }
  const dropped = withoutRetake(withoutUserAsk(record))
  const answer = wslMoveOrchestratorAnswerOf(record)
  const state = settled ?? wslMoveOrchestratorAnsweredState(answer) ?? { kind: 'pending' }
  return withWslMoveOrchestratorState(dropped, state, now, answer ? { answer } : {})
}

/** A wait only Orca's own moves would end, dropped while they are off: the prompt asks instead. */
export function withWslMoveOwnWaitDropped(
  ports: Pick<WslMoveOrchestratorPorts, 'autoMovesBridgeProjects' | 'unsettledMove' | 'now'>,
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  if (!wslMoveIsWaiting(record) || record.userAsked || ports.autoMovesBridgeProjects()) {
    return record
  }
  try {
    // An in-doubt move's own wait ends when its host answers.
    return ports.unsettledMove(record.distro) === 'in-doubt'
      ? record
      : withWslMoveUserAskDropped(record, ports.now())
  } catch {
    return record
  }
}

/** The automation ids `previous` held for a re-take that `next` no longer holds. */
export function droppedWslMoveRetakeAutomations(
  previous: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord
): string[] {
  const kept = new Set(next.retakeAutomations ?? [])
  return (previous?.retakeAutomations ?? []).filter((id) => !kept.has(id))
}

/**
 * A step's record with the user's Remove and Add on host marks it read before them kept, and a
 * notice the user dismissed since the step read `seen` left dismissed. No step writes the unlisted
 * workspaces, so the stored ones stay.
 */
export function withWslMoveUserListEdits(
  current: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord,
  seen?: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  const dismissed =
    next.notice !== undefined &&
    current !== undefined &&
    !current.notice &&
    JSON.stringify(seen?.notice) === JSON.stringify(next.notice)
  const { unlistedWorkspaces: _older, ...own } = dismissed ? withoutNotice(next) : next
  const unlisted = (current ?? next).unlistedWorkspaces
  const kept = { ...own, ...(unlisted ? { unlistedWorkspaces: unlisted } : {}) }
  if (!current?.newDistroProjects) {
    return kept
  }
  const marked = { ...kept, newDistroProjects: current.newDistroProjects }
  return withWslMoveNewDistroProjects(marked, kept.newDistroProjects?.projects ?? [])
}

function withoutNotice(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  const { notice: _dismissed, ...rest } = record
  return rest
}

/** A pending notice of Orca's own move is shown once its journal shows the move committed. */
export function withWslMoveAutoMoveNoticeConfirmed(
  record: WslMoveOrchestratorRecord,
  finishedMigrationId: string | undefined
): WslMoveOrchestratorRecord {
  const { notice } = record
  if (notice?.kind !== 'moved' || !notice.pending || notice.migrationId !== finishedMigrationId) {
    return record
  }
  // What the move left on this computer stays on the notice, and is told now it shows.
  const { pending: _committed, ...shown } = notice
  return withSkippedSeen({ ...record, notice: shown }, shown)
}

/** Turns back on the re-take automations `next` stops holding: never left off unseen. */
export function turnOnDroppedWslMoveRetake(
  ports: Pick<WslMoveOrchestratorPorts, 'turnOnRetakeAutomations'>,
  previous: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  const dropped = droppedWslMoveRetakeAutomations(previous, next)
  if (dropped.length > 0) {
    void ports.turnOnRetakeAutomations(dropped).catch((error: unknown) => {
      console.warn('[wsl-move] Could not turn automations back on', error)
    })
  }
  return next
}
