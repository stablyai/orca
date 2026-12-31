import type { WslMoveFinishedMove } from '../quiescence/wsl-move-moved-distro-check'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

/** The newest finished move; `unknown` when the journal cannot be read. */
export function readWslMoveFinishedMove(
  ports: Pick<WslMoveOrchestratorPorts, 'finishedMove'>,
  distro: string
): WslMoveFinishedMove | null | 'unknown' {
  try {
    return ports.finishedMove(distro)
  } catch {
    return 'unknown'
  }
}
