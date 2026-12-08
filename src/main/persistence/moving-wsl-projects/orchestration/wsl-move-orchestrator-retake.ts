/**
 * The user's own move and a replaced distro's re-take, as a record carries them between steps:
 * the ask lapses after a week, and a re-take's automations are never left off without a move.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveRetakeAutomations
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveRowKey } from '../cutover-recovery/wsl-move-retained-source'
import { withoutUserAsk } from './wsl-move-orchestrator-record-compare'
import { withWslMoveNewDistroProjects } from './wsl-move-orchestrator-new-distro-projects'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

export const WSL_MOVE_USER_ASK_LAPSE_MS = 7 * 24 * 60 * 60_000

/** The record with a week-old (or undated) ask dropped, so Stage 2's gate applies again. */
export function withWslMoveUserAskLapsed(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  const at = record.userAskedAt
  const live = record.userAsked && at !== undefined && now - at < WSL_MOVE_USER_ASK_LAPSE_MS
  return live ? record : withoutUserAsk(record)
}

/** The automation ids `previous` held for a re-take that `next` no longer holds. */
export function droppedWslMoveRetakeAutomations(
  previous: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord
): string[] {
  const kept = new Set((next.retakeAutomations ?? []).flatMap((group) => group.ids))
  const held = (previous?.retakeAutomations ?? []).flatMap((group) => group.ids)
  return [...new Set(held.filter((id) => !kept.has(id)))]
}

/** The ids of the dropped moves that still have a project in this move's plan. */
export function wslMoveRetakeAutomationsInPlan(
  groups: readonly WslMoveRetakeAutomations[],
  plan: { repoIds: readonly string[]; folderWorkspaceIds: readonly string[] } | null
): string[] {
  const planned = new Set([
    ...(plan?.repoIds ?? []).map((id) => wslMoveRowKey({ kind: 'repo', id })),
    ...(plan?.folderWorkspaceIds ?? []).map((id) => wslMoveRowKey({ kind: 'folder', id }))
  ])
  const ids = groups
    .filter((group) => group.projects.some((project) => planned.has(project)))
    .flatMap((group) => group.ids)
  return [...new Set(ids)]
}

/** A step's record with the user's Remove and Add on host marks it read before them kept. */
export function withWslMoveUserListEdits(
  current: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  if (!current?.newDistroProjects) {
    return next
  }
  const marked = { ...next, newDistroProjects: current.newDistroProjects }
  return withWslMoveNewDistroProjects(marked, next.newDistroProjects?.projects ?? [])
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
