const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'
// A program that never redraws on focus-in must not hold driving input forever.
const FOCUS_CLAIM_HOLD_MS = 500

/** Tracks the focus report a ?1004 program last received, so losing every viewer reports focus-out once. */
export class SessionFocusReport {
  // The arming that last heard ESC [ O; null once ESC [ I follows or nothing was reported to it.
  private focusOutArming: number | null = null
  private heldBytes: string | null = null
  private heldTimer: ReturnType<typeof setTimeout> | null = null
  private pendingFocusLoss = false
  private writeReport: ((report: string) => void) | null = null
  private flushHeld: ((bytes: string) => void) | null = null

  attach(writeReport: (report: string) => void, flushHeld: (bytes: string) => void): void {
    this.writeReport = writeReport
    this.flushHeld = flushHeld
  }

  observeInput(data: string, arming: number | null): void {
    const focusOutAt = data.lastIndexOf(FOCUS_OUT)
    const focusInAt = data.lastIndexOf(FOCUS_IN)
    if (focusOutAt > focusInAt) {
      this.focusOutArming = arming
    } else if (focusInAt > focusOutAt) {
      this.focusOutArming = null
    }
  }

  /**
   * The focus-out a vanished viewer never sent, or null when the program is unarmed or already told.
   * While driving bytes are held it defers: the held bytes were admitted under focus-in, so the
   * focus-out goes out after they flush, not before them.
   */
  takeFocusLoss(arming: number | null): string | null {
    if (arming === null || this.focusOutArming === arming) {
      return null
    }
    this.focusOutArming = arming
    if (this.heldBytes !== null) {
      this.pendingFocusLoss = true
      return null
    }
    return FOCUS_OUT
  }

  /**
   * Writes ESC[I and holds `data` for a driving write from a viewer that never focuses (mobile),
   * returning true when the caller must not dispatch yet. Held bytes release on the program's
   * first output after the focus-in, or when the fallback cap expires.
   */
  writeOrHold(data: string, claimFocus: boolean, arming: number | null): boolean {
    if (this.heldBytes !== null) {
      this.heldBytes += data
      return true
    }
    if (!claimFocus || !this.writeReport || !this.flushHeld) {
      return false
    }
    const focusIn = this.claimFocusGain(arming)
    if (!focusIn) {
      return false
    }
    this.writeReport(focusIn)
    this.heldBytes = data
    this.heldTimer = setTimeout(() => this.releaseHeld(), FOCUS_CLAIM_HOLD_MS)
    this.heldTimer.unref?.()
    return true
  }

  releaseHeldOnOutput(): void {
    this.releaseHeld()
  }

  /** Delivers held bytes now, ahead of a detach that would strand them in this process. */
  flushHeldBytes(): void {
    this.releaseHeld()
  }

  clearHeld(): void {
    this.heldBytes = null
    this.pendingFocusLoss = false
    if (this.heldTimer) {
      clearTimeout(this.heldTimer)
      this.heldTimer = null
    }
  }

  private releaseHeld(): void {
    if (this.heldBytes === null) {
      return
    }
    const bytes = this.heldBytes
    const emitLoss = this.pendingFocusLoss
    this.clearHeld()
    this.flushHeld?.(bytes)
    if (emitLoss) {
      this.writeReport?.(FOCUS_OUT)
    }
  }

  /** The focus-in a viewer that never focuses (mobile) still owes a ?1004 program that last heard focus-out. */
  private claimFocusGain(arming: number | null): string | null {
    if (arming === null || this.focusOutArming !== arming) {
      return null
    }
    this.focusOutArming = null
    return FOCUS_IN
  }
}
