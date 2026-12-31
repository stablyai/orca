/** A move the user started that fails keeps the bridge online: Orca may never try that distro itself. */
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { classifyWslMoveOutcome } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import {
  noteWslMoveOpenWork,
  noteWslUserMoveFailed,
  wslBridgeHeldThisRunOnly,
  wslHostFailureHolds
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'
import {
  wslMoveIsLeftToUser,
  wslMoveOpenWorkDetails,
  wslMoveOpenWorkReasons
} from './wsl-move-stopped-hold-online'

/** A click goes on, or the cause passes by itself. */
const NEVER_HOLDS: ReadonlySet<string> = new Set([
  'wsl_move_already_in_flight',
  'wsl_move_finished_earlier_move',
  'wsl_move_scope_changed',
  'wsl_move_distro_unverified'
])

/** Always refused before anything ran, so a later check that passes ends these even after Move. */
const CHECK_TELLS: ReadonlySet<string> = new Set([
  'wsl_move_already_in_flight',
  'wsl_move_host_unavailable',
  'wsl_move_host_update_required'
])

function failed(result: WslMovePreview | WslMoveResult): boolean {
  if (result.outcome === 'refused' && result.code === 'wsl_move_host_unavailable') {
    const { hostFailure } = result
    // `distro_unsupported` is what WSL 1 gives; an Add of another unsupported distro holds by itself.
    return (
      hostFailure !== undefined &&
      hostFailure !== 'distro_unsupported' &&
      wslHostFailureHolds(hostFailure)
    )
  }
  const outcome = classifyWslMoveOutcome(result)
  return outcome.next === 'parked'
    ? outcome.reason !== 'not-now' && outcome.reason !== 'finish-pending'
    : outcome.next === 'transient' && !outcome.excused && !NEVER_HOLDS.has(outcome.reason)
}

/** `started`: from Move, not from the dialog's check. */
export function noteUserMoveResult(
  distro: string,
  result: WslMovePreview | WslMoveResult,
  started: boolean
): void {
  if (failed(result)) {
    const ran = started && !(result.outcome === 'refused' && CHECK_TELLS.has(result.code))
    void noteWslUserMoveFailed(distro, ran)
  }
}

/** Work in the way of the user's move brings the projects back at once, so they can end it. */
export async function holdingForOpenWork<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T,
  record: WslMoveOrchestratorRecord | undefined
): Promise<T> {
  const blockers = 'blockers' in result ? (result.blockers ?? []) : []
  const reasons = wslMoveOpenWorkReasons(blockers)
  if (reasons.length === 0) {
    return result
  }
  const thisRun = record !== undefined && wslMoveIsLeftToUser(record)
  await noteWslMoveOpenWork(distro, reasons, thisRun, wslMoveOpenWorkDetails(blockers))
  return thisRun && (await wslBridgeHeldThisRunOnly())
    ? { ...result, usableUntilRestart: true }
    : result
}
