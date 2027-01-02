import type { WslMoveCutover } from '#shared/wsl-move/wsl-move-cutover'
import {
  WSL_MOVE_TERMINALS_STARTED_DETAIL,
  type WslMoveRefusal
} from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveChatBlockers } from '../quiescence/wsl-move-terminal-gate'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import type { WslMovePrepared } from './wsl-move-driver-plan'
import { refusal } from './wsl-move-driver-plan-export'

/** A deliberate stop; `refusal` is what the user sees once the move is back at zero. */
export class WslMoveStop extends Error {
  constructor(
    message: string,
    readonly refusal?: WslMoveRefusal
  ) {
    super(message)
  }
}

/**
 * The quiesce proved exit once; a terminal in scope, or a chat's agent, that started since would
 * outlive the commit in a moved folder. Nothing awaits between the chat read and the commit request.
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
    const detail = WSL_MOVE_TERMINALS_STARTED_DETAIL
    throw new WslMoveStop(
      detail,
      refusal('wsl_move_pause_failed', {
        detail,
        pauseReason: 'terminals_live',
        liveTerminal: proof.liveTerminal,
        terminalNames: proof.terminalNames
      })
    )
  }
  if (proof.verdict === 'unverifiable') {
    // The quiesce's own wording, so both proofs read alike in the result.
    const detail = `exit-unverifiable: ${proof.reason}`
    throw new WslMoveStop(
      detail,
      refusal('wsl_move_pause_failed', {
        detail,
        pauseReason: proof.pauseReason,
        otherDaemon: proof.otherDaemon,
        terminalNames: proof.terminalNames
      })
    )
  }
  const blockers = wslMoveChatBlockers((await deps.gateInputs(prepared.scope)).chats)
  if (blockers.length > 0) {
    throw new WslMoveStop(
      'chats-working-after-pause',
      refusal('wsl_move_terminals_blocked', { blockers })
    )
  }
}
