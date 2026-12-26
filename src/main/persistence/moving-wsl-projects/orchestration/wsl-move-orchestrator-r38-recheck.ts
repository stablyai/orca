/**
 * The replaced-distro check at startup, from the registry alone: with every project moved, nothing
 * opens a bridge project and a stopped distro's host never turns ready, so a replacement made while
 * Orca was closed would go unseen. Reads the registry only; never connects or boots anything.
 */
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  applyWslMovedDistroVerdict,
  type WslMovedDistroVerdict
} from './wsl-move-orchestrator-external-transitions'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'
import { withWslMoveUserListEdits } from './wsl-move-orchestrator-retake'
import { withAcceptedWslDistro } from '../quiescence/wsl-move-moved-distro-check'
import { readWslMoveFinishedMove } from './wsl-move-orchestrator-finished-move'

export async function recheckWslMovedDistros(input: {
  ports: Pick<WslMoveOrchestratorPorts, 'finishedMove' | 'checkMovedDistro' | 'now'>
  distros: readonly string[]
  mayCheck: (key: string) => boolean
  /** The record stored now. */
  recordFor: (key: string, distro: string) => WslMoveOrchestratorRecord
  changedUnder: (key: string, seen: WslMoveOrchestratorRecord) => boolean
  commit: (key: string, next: WslMoveOrchestratorRecord) => void
}): Promise<void> {
  const { ports } = input
  for (const distro of input.distros) {
    const key = wslMoveJournalKey(distro)
    if (!input.mayCheck(key)) {
      continue
    }
    const finished = readWslMoveFinishedMove(ports, distro)
    if (!finished || finished === 'unknown') {
      continue
    }
    const seen = input.recordFor(key, distro)
    const verdict = await ports
      .checkMovedDistro(distro, withAcceptedWslDistro(finished, seen.acceptedDistro))
      .catch((): WslMovedDistroVerdict => 'unknown')
    const next = applyWslMovedDistroVerdict(seen, verdict, ports.now())
    // Unchanged records are not written: a distro with no record keeps none.
    if (next !== seen && input.mayCheck(key) && !input.changedUnder(key, seen)) {
      // The user's Remove or Add on host made during the registry read stays marked.
      input.commit(key, withWslMoveUserListEdits(input.recordFor(key, distro), next))
    }
  }
}
