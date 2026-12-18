import type { Store } from '../../../persistence/loading-store/store'
import { isCurrentPtyExit, ptyIncarnationById, ptyOwnership } from './ownership-state'
import { getRelayPtyId } from './registry'
import { clearProviderPtyState } from './state-cleanup'
import {
  PtyExitProof,
  type PtyRetirementEvidence
} from '../../../pty/process-retirement/pty-exit-proof'

export function isPtyAlreadyGoneError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /Session not found/i.test(message)
}

/** Returns the retired incarnation, or `null` when the proof names a different incarnation than
 *  the record's: a same-id respawn owns it now, so nothing is retired. A proof naming none still
 *  retires: owner reconciliation can stamp the same process's incarnation mid-stop. */
export function finishPtyShutdown(
  id: string,
  connectionId: string | null | undefined,
  store: Store | undefined,
  evidence: PtyRetirementEvidence
): string | undefined | null {
  if (
    evidence instanceof PtyExitProof &&
    evidence.incarnationId !== undefined &&
    !isCurrentPtyExit({ id, incarnationId: evidence.incarnationId })
  ) {
    return null
  }
  const incarnationId =
    ptyIncarnationById.get(id) ??
    (evidence instanceof PtyExitProof ? evidence.incarnationId : undefined)
  clearProviderPtyState(id, evidence instanceof PtyExitProof ? { exitProven: true } : {})
  if (connectionId) {
    // Keeps any relay-era undelivered stop on the lease: only host evidence may retire it.
    store?.markSshRemotePtyLease(connectionId, getRelayPtyId(connectionId, id), evidence)
  }
  ptyOwnership.delete(id)
  return incarnationId
}
