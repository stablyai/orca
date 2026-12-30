/**
 * The step's settling of an earlier move an interruption left unfinished. It runs whoever started
 * that move and whether or not Orca's own moves are on, and never starts one. Its host is reached
 * only while the distro runs.
 */
import { wslHostFailureReason } from '../../../wsl/host-lifecycle/wsl-host-failure-reason'
import type {
  WslMoveRefusal,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type {
  WslMoveHostReadiness,
  WslMoveOrchestratorPorts,
  WslMoveUnsettledMove
} from './wsl-move-orchestrator-ports'
import type {
  WslMoveOrchestratorStepContext,
  WslMoveOrchestratorStepEnd
} from './wsl-move-orchestrator-step'
import { readWslMoveFinishedMove } from './wsl-move-orchestrator-finished-move'
import { isWslMoveInFlight } from './wsl-move-orchestrator-record-compare'
import { settleWslMoveOrchestratorRecord } from './wsl-move-orchestrator-external-transitions'
import {
  turnOnDroppedWslMoveRetake,
  withWslMoveOwnWaitDropped
} from './wsl-move-orchestrator-retake'
import {
  withoutWslMoveFailedTries,
  withWslMoveFailedTry,
  wslHostNotAtFault
} from './wsl-move-orchestrator-failing'
import { classifyWslMoveOutcome } from './wsl-move-orchestrator-outcome'
import { withWslMoveOrchestratorState, wslMoveIsWaiting } from './wsl-move-orchestrator-transitions'
import {
  hostSetupWait,
  isHostSetupError,
  withHostSetupWaitEnded
} from './wsl-move-orchestrator-host-setup-wait'

export type WslMoveSettleStep = Pick<
  WslMoveOrchestratorStepContext,
  'ports' | 'record' | 'changedUnder' | 'commit'
> & {
  apply: (
    record: WslMoveOrchestratorRecord,
    cause: WslMoveResult,
    paused?: boolean
  ) => WslMoveOrchestratorRecord
  /** Asked before the host is reached; false when the step ends here, its record stored. */
  isSameDistro: () => Promise<boolean>
}

/** The record the step goes on with, or how it ends. */
export async function settleUnfinishedWslMove(
  step: WslMoveSettleStep,
  distro: string,
  trigger: WslMoveOrchestratorTrigger
): Promise<{ record: WslMoveOrchestratorRecord } | { end: WslMoveOrchestratorStepEnd }> {
  const settled = await settleInDoubtMove(step, distro, trigger)
  if (settled === null || settled === 'held') {
    return { end: settled ? { held: true } : undefined }
  }
  const dropped = withWslMoveOwnWaitDropped(step.ports, settled)
  return { record: dropped === settled ? settled : step.commit(dropped) }
}

/**
 * Orca's own step stops here when nothing local could move: neither the host (Orca may have stopped
 * it as idle) nor the window is asked. Also when the user acted meanwhile.
 */
export async function endsWithNothingToMove(
  { ports, record, changedUnder, commit, apply }: Omit<WslMoveSettleStep, 'isSameDistro'>,
  distro: string
): Promise<boolean> {
  const mayHaveWork = await ports.mayHaveWork(distro).catch(() => true)
  if (changedUnder(record)) {
    return true
  }
  if (!mayHaveWork) {
    const nothingNew: WslMoveRefusal = { outcome: 'refused', code: 'wsl_move_nothing_new' }
    commit(apply(record, nothingNew), nothingNew)
  }
  return !mayHaveWork
}

/** A record read at startup, made true to what survived and to whether Orca's own moves are on. */
export function adoptWslMoveRecord(
  ports: WslMoveOrchestratorPorts,
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorRecord {
  // Each app start tries again, as it did before a failed set-up was stored.
  const settled = settleWslMoveOrchestratorRecord(
    withHostSetupWaitEnded(record, ports.now()),
    ports.now()
  )
  return turnOnDroppedWslMoveRetake(ports, record, withWslMoveOwnWaitDropped(ports, settled))
}

/** A park is the user's choice or theirs to end, so settling leaves it, except one that only waited for this. */
function waitedForSettling({ state }: WslMoveOrchestratorRecord): boolean {
  return (
    state.kind === 'parked' && (state.reason === 'stuck' || state.reason === 'host-update-required')
  )
}

/** The record once Orca's own lost move is settled: finished, or a failed try. Null without one. */
function settledLostMove(
  { ports, commit, apply }: WslMoveSettleStep,
  record: WslMoveOrchestratorRecord,
  distro: string
): WslMoveOrchestratorRecord | null {
  const { lostMove, ...rest } = record
  if (!lostMove || !(isWslMoveInFlight(record) || waitedForSettling(record))) {
    return null
  }
  const finished = readWslMoveFinishedMove(ports, distro)
  if (finished !== 'unknown' && finished?.migrationId === lostMove) {
    const fresh = { attempts: 0, oneMoreTryUsed: undefined }
    return commit(withWslMoveOrchestratorState(rest, { kind: 'pending' }, ports.now(), fresh))
  }
  const reset = { outcome: 'reset', migrationId: lostMove, detail: 'host_lost' } as const
  return commit(apply(rest, reset, true), reset)
}

/** Null ends the step; `held`: a timer step that learned nothing. */
async function settleInDoubtMove(
  step: WslMoveSettleStep,
  distro: string,
  trigger: WslMoveOrchestratorTrigger
): Promise<WslMoveOrchestratorRecord | 'held' | null> {
  const { ports, record, changedUnder, commit, apply } = step
  let unsettled: WslMoveUnsettledMove | null
  try {
    unsettled = ports.unsettledMove(distro)
  } catch {
    return null
  }
  const moveTo = (state: WslMoveOrchestratorState): WslMoveOrchestratorRecord =>
    commit(withWslMoveOrchestratorState(record, state, ports.now()))
  const { state } = record
  if (unsettled !== 'in-doubt') {
    // Settled since by a restart or the user's own move.
    const lost = unsettled ? null : settledLostMove(step, record, distro)
    if (lost) {
      return lost
    }
    return state.kind !== 'waiting-for-host'
      ? record
      : moveTo(unsettled ? { kind: 'parked', reason: 'finish-pending' } : { kind: 'pending' })
  }
  if (
    state.kind === 'distro-gone' ||
    state.kind === 'distro-replaced' ||
    (state.kind === 'backoff' && ports.now() < state.nextAttemptAt)
  ) {
    return null
  }
  const hostReady = ports.isHostReady(distro)
  if (trigger === 'timer' && !hostReady && !wslMoveIsWaiting(record)) {
    return 'held'
  }
  if (!(await step.isSameDistro())) {
    return null
  }
  if (trigger !== 'timer' || !hostReady) {
    // Asked first, and told to connect only: the user may remove the host while it is readied.
    const nobodyActed = trigger !== 'project-opened'
    const readiness = (await ports.hasHost(distro))
      ? await ports
          .prepareHost(distro, () => !changedUnder(record), nobodyActed, true)
          .catch((): WslMoveHostReadiness => 'unverifiable')
      : 'failed'
    // A park is the user's to end, and a move waiting for its host says so until it connects.
    const retried = state.kind !== 'parked' && state.kind !== 'waiting-for-host'
    if (isHostSetupError(readiness) && retried && !changedUnder(record)) {
      const { refused, waits } = hostSetupWait(record, readiness, (refusal) =>
        apply(record, refusal)
      )
      commit(waits, refused)
    } else if (
      isHostSetupError(readiness) &&
      state.kind === 'waiting-for-host' &&
      !changedUnder(record)
    ) {
      commit(withWslMoveFailedTry(record, wslHostNotAtFault(readiness.failed), ports.now()))
      return null
    }
    if (readiness !== 'ready' || changedUnder(record)) {
      return null
    }
  }
  let refused: WslMoveRefusal | null
  try {
    refused = await ports.settleMove(distro)
  } catch (error) {
    console.warn('[wsl-move] Could not settle an earlier move:', error)
    refused = {
      outcome: 'refused',
      code: 'wsl_move_host_unavailable',
      hostFailure: wslHostFailureReason(error)
    }
  }
  if (changedUnder(record)) {
    return null
  }
  const waitedForThis = waitedForSettling(record)
  if (!refused) {
    const met = withoutWslMoveFailedTries(record, ports.now(), 'answer')
    const lost = settledLostMove(step, met, distro)
    if (lost) {
      return lost
    }
    if (waitedForThis || state.kind === 'waiting-for-host') {
      return commit(withWslMoveOrchestratorState(met, { kind: 'pending' }, ports.now()))
    }
    return met === record ? record : commit(met)
  }
  const outcome = classifyWslMoveOutcome(refused)
  if (state.kind !== 'parked' || (waitedForThis && outcome.next === 'parked')) {
    commit(apply(record, refused), refused)
  }
  return null
}
