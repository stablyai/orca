import { splitTerminalInputChunks } from '../../../shared/terminal/input/terminal-input'

const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'
// A program that never redraws on focus-in must not hold driving input forever.
const FOCUS_CLAIM_HOLD_MS = 500
// Releasing early beats letting the held batch grow into one backend write the PTY channel drops whole.
const FOCUS_HOLD_MAX_BYTES = 1024 * 1024

/** Tracks the focus report a ?1004 program last received, so losing every viewer reports focus-out once. */
export class SessionFocusReport {
  // The arming that last heard ESC [ O; null once ESC [ I follows or nothing was reported to it.
  private focusOutArming: number | null = null
  private heldChunks: string[] | null = null
  private heldBytes = 0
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
      this.pendingFocusLoss = false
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
    if (this.heldChunks !== null) {
      this.pendingFocusLoss = true
      return null
    }
    return FOCUS_OUT
  }

  /**
   * Writes ESC[I and holds `data` for a driving write from a viewer that never focuses (mobile),
   * returning true when the caller must not dispatch yet. Held bytes release on the program's
   * first output after the focus-in, or when the fallback cap expires. An explicit opt-out
   * (`claimFocus === false`) flushes any existing hold first so guarded writes dispatch
   * immediately, never parked behind bytes admitted under an earlier check.
   */
  writeOrHold(data: string, claimFocus: boolean | undefined, arming: number | null): boolean {
    if (this.heldChunks !== null) {
      if (claimFocus === false) {
        this.releaseHeld()
        return false
      }
      this.hold(data)
      return true
    }
    if (claimFocus !== true || !this.writeReport || !this.flushHeld) {
      return false
    }
    const focusIn = this.claimFocusGain(arming)
    if (!focusIn) {
      return false
    }
    this.writeReport(focusIn)
    this.heldChunks = []
    this.heldBytes = 0
    this.hold(data)
    if (this.heldChunks !== null) {
      this.heldTimer = setTimeout(() => this.releaseHeld(), FOCUS_CLAIM_HOLD_MS)
      this.heldTimer.unref?.()
    }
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
    this.heldChunks = null
    this.heldBytes = 0
    this.pendingFocusLoss = false
    if (this.heldTimer) {
      clearTimeout(this.heldTimer)
      this.heldTimer = null
    }
  }

  private hold(data: string): void {
    const chunks = splitTerminalInputChunks(data)
    this.heldChunks?.push(...chunks)
    for (const chunk of chunks) {
      this.heldBytes += Buffer.byteLength(chunk)
    }
    if (this.heldBytes > FOCUS_HOLD_MAX_BYTES) {
      this.releaseHeld()
    }
  }

  private releaseHeld(): void {
    if (this.heldChunks === null) {
      return
    }
    const chunks = this.heldChunks
    const emitLoss = this.pendingFocusLoss
    this.clearHeld()
    for (const chunk of chunks) {
      this.flushHeld?.(chunk)
    }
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
