const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'

/** Tracks the focus report a ?1004 program last received, so losing every viewer reports focus-out once. */
export class SessionFocusReport {
  // The arming that last heard ESC [ O; null once ESC [ I follows or nothing was reported to it.
  private focusOutArming: number | null = null
  private gain: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null

  /** Wait for the focus redraw before the runtime checks and dispatches its still-unwritten input. */
  prepareInput(arming: number | null, write: (data: string) => void): Promise<void> | undefined {
    if (this.gain) {
      return this.gain.promise
    }
    if (arming === null || this.focusOutArming !== arming) {
      return
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const timer = setTimeout(() => this.finishGain(), 500)
    timer.unref?.()
    this.gain = { promise, resolve, reject, timer }
    this.focusOutArming = null
    try {
      write(FOCUS_IN)
    } catch (error) {
      this.focusOutArming = arming
      this.finishGain(
        error instanceof Error ? error : new Error('terminal_focus_write_failed', { cause: error })
      )
    }
    return promise
  }

  finishGain(error?: Error): void {
    const gain = this.gain
    this.gain = null
    if (gain) {
      clearTimeout(gain.timer)
      if (error) {
        gain.reject(error)
      } else {
        gain.resolve()
      }
    }
  }

  observeInput(data: string, arming: number | null): void {
    const focusOutAt = data.lastIndexOf(FOCUS_OUT)
    const focusInAt = data.lastIndexOf(FOCUS_IN)
    if (focusOutAt > focusInAt) {
      this.recordFocusLoss(arming)
    } else if (focusInAt > focusOutAt) {
      this.focusOutArming = null
    }
  }

  /** The focus-out a vanished viewer never sent, or null when the program is unarmed or already told. */
  takeFocusLoss(arming: number | null): string | null {
    if (arming === null || this.focusOutArming === arming) {
      return null
    }
    this.recordFocusLoss(arming)
    return FOCUS_OUT
  }

  private recordFocusLoss(arming: number | null): void {
    this.focusOutArming = arming
    if (this.gain) {
      this.finishGain(new Error('terminal_focus_superseded'))
    }
  }
}
