/** Settling a move an interruption left unfinished, without planning or starting another. */
import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { runAsWslBridgeMove } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { readWslMoveChainSummary } from '../cutover-recovery/wsl-move-cutover-journal'
import type { WslMoveUnsettledMove } from '../orchestration/wsl-move-orchestrator-ports'
import {
  claimWslMoveRun,
  releaseWslMoveRun,
  wslMoveClaimRefusal
} from '../orchestration/wsl-move-running-moves'
import { connectWslMoveHost, settleInterruptedWslMove } from './wsl-move-driver-plan'
import { refusal } from './wsl-move-driver-plan-export'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

const COMMITTED = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/** From the journal alone; throws when it cannot be read. */
export function readUnsettledWslMove(
  userDataPath: string,
  distro: string
): WslMoveUnsettledMove | null {
  const { headPhase } = readWslMoveChainSummary(userDataPath, wslMoveJournalKey(distro))
  const phase = headPhase ? WSL_MOVE_CUTOVER_PHASES.indexOf(headPhase) : Infinity
  return phase < COMMITTED ? 'in-doubt' : phase === COMMITTED ? 'finish-pending' : null
}

/** Null once the earlier move is back to zero; a committed one is left for the next start to finish. */
export async function settleWslMoveOnly(
  deps: WslMoveDriverDeps,
  distro: string
): Promise<WslMoveRefusal | null> {
  const running = claimWslMoveRun(distro)
  if (!running) {
    return refusal(wslMoveClaimRefusal(distro))
  }
  try {
    // Resetting a move puts its project back, which may read it while the bridge is offline.
    return await runAsWslBridgeMove(async () => {
      const host = await connectWslMoveHost(deps, { distro }, true)
      return 'outcome' in host
        ? host
        : settleInterruptedWslMove(deps, host, { distro }, 'finish-at-restart')
    })
  } finally {
    releaseWslMoveRun(distro, running)
  }
}
