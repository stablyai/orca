/**
 * The user's own move and a replaced distro's re-take, as a record carries them between steps:
 * the ask lapses after a week, and a re-take's automations are never left off without a move.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslMoveOrchestratorAnsweredState,
  wslMoveOrchestratorAnswerOf
} from '../../../../shared/wsl-move/wsl-move-orchestrator-answer'
import {
  isWslMoveInFlight,
  withoutRetake,
  withoutUserAsk
} from './wsl-move-orchestrator-record-compare'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-transitions'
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
 * notice the user dismissed since the step read `seen` left dismissed.
 */
export function withWslMoveUserListEdits(
  current: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord,
  seen?: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  const notice = next.autoMoveNotice
  const dismissed =
    notice !== undefined &&
    current !== undefined &&
    !current.autoMoveNotice &&
    seen?.autoMoveNotice?.migrationId === notice.migrationId
  const kept = dismissed ? withoutAutoMoveNotice(next) : next
  if (!current?.newDistroProjects) {
    return kept
  }
  const marked = { ...kept, newDistroProjects: current.newDistroProjects }
  return withWslMoveNewDistroProjects(marked, kept.newDistroProjects?.projects ?? [])
}

function withoutAutoMoveNotice(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  const { autoMoveNotice: _dismissed, ...rest } = record
  return rest
}

/** A pending notice of Orca's own move is shown once its journal shows the move committed. */
export function withWslMoveAutoMoveNoticeConfirmed(
  record: WslMoveOrchestratorRecord,
  finishedMigrationId: string | undefined
): WslMoveOrchestratorRecord {
  const notice = record.autoMoveNotice
  return notice?.pending && notice.migrationId === finishedMigrationId
    ? { ...record, autoMoveNotice: { migrationId: notice.migrationId } }
    : record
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
