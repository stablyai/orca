// A hovering mouse reports continuously, so this bounds the proofs asked of a live mouse program.
const PROOF_INTERVAL_MS = 2_000

/** Turns off the mouse tracking a killed program left armed: its reports would otherwise type into the shell's prompt. */
export function createStaleMouseTrackingGuard(deps: {
  getPtyId: () => string | null
  /** False when no mouse mode is armed, or when the pane's host cannot prove who armed it. */
  mayBeStale: (ptyId: string) => boolean
  confirmStale: (ptyId: string) => Promise<boolean>
  resetMouseReporting: () => void
  now?: () => number
}): { observeUserInput: (isMouseReport: boolean) => void } {
  const now = deps.now ?? Date.now
  let lastProof = { ptyId: '', at: Number.NEGATIVE_INFINITY }
  // Typed input may launch a program, so a proof requested before it is stale.
  let typedInputs = 0

  const resetIfStale = async (ptyId: string): Promise<void> => {
    const typedInputsBefore = typedInputs
    const confirmed = await deps.confirmStale(ptyId).catch(() => false)
    if (
      confirmed &&
      typedInputs === typedInputsBefore &&
      deps.getPtyId() === ptyId &&
      deps.mayBeStale(ptyId)
    ) {
      deps.resetMouseReporting()
    }
  }

  return {
    observeUserInput(isMouseReport) {
      if (!isMouseReport) {
        typedInputs += 1
        return
      }
      const ptyId = deps.getPtyId()
      const at = now()
      if (
        !ptyId ||
        (lastProof.ptyId === ptyId && at - lastProof.at < PROOF_INTERVAL_MS) ||
        !deps.mayBeStale(ptyId)
      ) {
        return
      }
      lastProof = { ptyId, at }
      void resetIfStale(ptyId)
    }
  }
}
