import type { PtyRuntimeControllerDeps } from './controller-deps'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  PtyExitProof,
  PtyRetirementWithoutProof,
  type PtyRetirementEvidence
} from '../../../pty/process-retirement/pty-exit-proof'

export type SyntheticExitDelivery =
  | Pick<PtyRuntimeControllerDeps, 'rememberSyntheticKillExit' | 'sendPtyExitToRenderer'>
  | { deferSyntheticExit: PtyRuntimeControllerDeps['sendPtyExitToRenderer'] }

/** Unproved synthetic exit stays unverifiable; rejected incarnation proof publishes nothing for a same-ID respawn. */
export function publishSyntheticExit(
  deps: SyntheticExitDelivery & {
    runtime?: Pick<OrcaRuntimeService, 'onPtyExit' | 'markPtyLivenessUnverifiable'>
  },
  ptyId: string,
  code: number,
  incarnationId: string | undefined | null,
  evidence: PtyRetirementEvidence
): void {
  if (incarnationId === null) {
    return
  }
  if (evidence instanceof PtyRetirementWithoutProof) {
    deps.runtime?.markPtyLivenessUnverifiable?.(ptyId, evidence.unverifiableReason)
  }
  if (
    evidence instanceof PtyExitProof &&
    (evidence.source === 'exit-observed' ||
      evidence.source === 'absent' ||
      evidence.source === 'stop-confirmed')
  ) {
    deps.runtime?.onPtyExit(ptyId, code, incarnationId, { hostExitConfirmed: true })
  } else {
    deps.runtime?.onPtyExit(ptyId, code, incarnationId)
  }
  const event = { id: ptyId, code, ...(incarnationId ? { incarnationId } : {}) }
  if ('deferSyntheticExit' in deps) {
    deps.deferSyntheticExit(event)
    return
  }
  deps.rememberSyntheticKillExit(ptyId, incarnationId)
  deps.sendPtyExitToRenderer(event)
}
