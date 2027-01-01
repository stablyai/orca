/** A move the user started that fails keeps the bridge online: Orca may never try that distro itself. */
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { classifyWslMoveOutcome } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import { wslHostNotAtFault } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failing'
import type { WslMoveOrchestratorPorts } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { WSL_MOVE_WINDOW_UNAVAILABLE } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-failures'
import { wslHostFailureReason } from '../../wsl/host-lifecycle/setup-failures/wsl-host-failure-reason'
import { confirmedRunning } from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-distro-checks'
import {
  noteWslMoveOpenWork,
  noteWslUserMoveFailed,
  wslBridgeHeldThisRunOnly,
  wslHostFailureHolds,
  wslMoveChecksPassed
} from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-failures'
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

/** Passes by itself for a set-up, but Orca may never ask again after the user's own try. */
const LOST_HOST: ReadonlySet<WslHostFailureReason> = new Set(['contact_lost', 'no_answer'])

async function failed(distro: string, result: WslMovePreview | WslMoveResult): Promise<boolean> {
  if (result.outcome === 'refused' && result.code === 'wsl_move_host_unavailable') {
    const { hostFailure } = result
    if (hostFailure !== undefined && LOST_HOST.has(hostFailure)) {
      // A distro that stopped takes its host along: no failure.
      return await confirmedRunning(distro)
    }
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

/**
 * `started`: from Move, not from the dialog's check; only a finished move ends its hold, however
 * early it was refused. `counts`: asked right before the hold is saved.
 */
export async function noteUserMoveResult(
  distro: string,
  result: WslMovePreview | WslMoveResult,
  started: boolean,
  counts: () => boolean | Promise<boolean> = () => true
): Promise<void> {
  if ((await failed(distro, result)) && (await counts())) {
    await noteWslUserMoveFailed(distro, started)
  }
}

/**
 * The user's own check or move, whose throw is a failure too. The hold is awaited, so the projects
 * are back before the error shows. `stillWanted`: false once they cancelled.
 */
export async function notingUserMove<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  started: boolean,
  run: () => Promise<T>,
  stillWanted: () => boolean | Promise<boolean> = () => true
): Promise<T> {
  const passed = wslMoveChecksPassed(distro)
  // A newer check that passed ended what this check would hold for, never a move that failed since.
  const counts = async (): Promise<boolean> =>
    (await stillWanted()) && (started || wslMoveChecksPassed(distro) === passed)
  let result: T
  try {
    result = await run()
  } catch (error) {
    if ((await stillWanted()) && (await threwByItself(distro, error)) && (await counts())) {
      await noteWslUserMoveFailed(distro, started)
    }
    throw error
  }
  if (await stillWanted()) {
    await noteUserMoveResult(distro, result, started, counts)
  }
  return result
}

type Ports = Pick<WslMoveOrchestratorPorts, 'preview' | 'start'>

/** Retry in the status line, as the dialog's check; Orca's own tries hold only once they keep failing. */
export function notingUsersPreview(preview: Ports['preview']): Ports['preview'] {
  return (distro, userAsked, initiator, stillWanted) => {
    const run = () => preview(distro, userAsked, initiator, stillWanted)
    return initiator === 'user' ? notingUserMove(distro, false, run, stillWanted) : run()
  }
}

export function notingUsersStart(start: Ports['start']): Ports['start'] {
  return (distro, stillWanted, fromPreview, initiator, prepare) => {
    // Withdrawn while the window was asked; once it goes on, its failure counts whatever is chosen.
    let goesOn = false
    const mayGoOn = async (): Promise<boolean> => {
      const wanted = await stillWanted()
      goesOn ||= wanted
      return wanted
    }
    const run = () => start(distro, mayGoOn, fromPreview, initiator, prepare)
    return initiator === 'user'
      ? notingUserMove(distro, true, run, () => goesOn || stillWanted())
      : run()
  }
}

/** Not a distro that was stopped or left stopped, which fails every call. */
async function threwByItself(distro: string, error: unknown): Promise<boolean> {
  if (error instanceof Error && error.message === WSL_MOVE_WINDOW_UNAVAILABLE) {
    return true
  }
  return !wslHostNotAtFault(wslHostFailureReason(error)) && (await confirmedRunning(distro))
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
