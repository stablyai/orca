import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import type { WslMovePrepared } from './wsl-move-driver-plan'

/** A deliberate stop; `refusal` is what the user sees once the move is back at zero. */
export class WslMoveStop extends Error {
  constructor(
    message: string,
    readonly refusal?: Pick<WslMoveRefusal, 'pauseReason' | 'terminalNames' | 'otherDaemon'>
  ) {
    super(message)
  }
}

/**
 * The quiesce proved exit once; a terminal in scope that started since would outlive the commit in
 * a moved folder. Nothing awaits between this census and the commit request.
 */
export async function proveStillExited(
  deps: WslMoveDriverDeps,
  quiesced: WslMoveCutover,
  prepared: WslMovePrepared
): Promise<void> {
  const proof = await deps.quiesce.proveExited({
    distro: quiesced.manifest.source.distro,
    mappedDrives: quiesced.mappedDrives ?? [],
    workspaceKeys: prepared.scope.workspaceKeys,
    sessionIds: new Set(quiesced.provenExitedSessionIds)
  })
  if (proof.verdict === 'live') {
    throw new WslMoveStop('terminals-started-after-pause', {
      pauseReason: 'terminals_live',
      terminalNames: proof.terminalNames
    })
  }
  if (proof.verdict === 'unverifiable') {
    // The quiesce's own wording, so both proofs read alike in the result.
    throw new WslMoveStop(`exit-unverifiable: ${proof.reason}`, {
      pauseReason: proof.pauseReason,
      otherDaemon: proof.otherDaemon,
      terminalNames: proof.terminalNames
    })
  }
}
