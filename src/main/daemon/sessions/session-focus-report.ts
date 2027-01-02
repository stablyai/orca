import type { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'

const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'

/** Tracks the focus report a ?1004 program last received, so losing every viewer reports focus-out once. */
export class SessionFocusReport {
  // The arming that last heard ESC [ O; null once ESC [ I follows or nothing was reported to it.
  private focusOutArming: number | null = null
  private pendingLoss: { arming: number } | null = null
  private gain: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: Error) => void
    timer?: ReturnType<typeof setTimeout>
  } | null = null

  /** Wait for the focus redraw before the runtime checks and dispatches its still-unwritten input. */
  prepareInput(
    barrier: TerminalShellRecoveryBarrier,
    write: (data: string) => void
  ): Promise<void> | undefined {
    this.pendingLoss = null
    if (this.gain) {
      return this.gain.promise
    }
    const arming = barrier.focusReportingArming
    if (arming === null || this.focusOutArming !== arming) {
      return
    }
    const gain = Promise.withResolvers<void>()
    this.gain = gain
    if (barrier.hasHeldOutput) {
      void barrier.awaitFocusRecovery(arming).then(() => {
        // Explicit focus or a newer request may have taken over during shell recovery.
        if (this.gain !== gain) {
          return
        }
        if (barrier.focusReportingArming !== arming) {
          this.finishGain()
          return
        }
        if (this.gain.timer) {
          return
        }
        if (barrier.hasHeldOutput) {
          this.finishGain(new Error('terminal_focus_superseded'))
        } else {
          this.sendGain(arming, write)
        }
      })
    } else {
      this.sendGain(arming, write)
    }
    return gain.promise
  }

  private sendGain(arming: number, write: (data: string) => void): void {
    this.focusGained()
    try {
      write(FOCUS_IN)
    } catch (error) {
      this.focusOutArming = arming
      this.finishGain(
        error instanceof Error ? error : new Error('terminal_focus_write_failed', { cause: error })
      )
    }
  }

  private focusGained(): void {
    this.pendingLoss = null
    this.focusOutArming = null
    if (this.gain && !this.gain.timer) {
      this.gain.timer = setTimeout(() => this.finishGain(), 500)
      this.gain.timer.unref?.()
    }
  }

  noteOutput(): void {
    if (this.gain?.timer) {
      this.finishGain()
    }
  }

  finishGain(error?: Error): void {
    const gain = this.gain
    if (gain) {
      this.gain = null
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
      this.focusGained()
    }
  }

  reportFocusLost(barrier: TerminalShellRecoveryBarrier, write: (data: string) => void): void {
    const arming = barrier.focusReportingArming
    if (arming === null || this.pendingLoss?.arming === arming) {
      return
    }
    this.supersedeGain()
    if (this.focusOutArming === arming) {
      return
    }
    if (!barrier.hasHeldOutput) {
      this.focusOutArming = arming
      write(FOCUS_OUT)
      return
    }
    const loss = { arming }
    this.pendingLoss = loss
    void barrier
      .idle()
      .then(() => {
        if (this.pendingLoss !== loss) {
          return
        }
        this.pendingLoss = null
        // Recheck each exit mark until the same program can safely hear the report.
        if (barrier.focusReportingArming === arming) {
          this.reportFocusLost(barrier, write)
        }
      })
      .catch(() => {
        /* The last viewer has already left. */
      })
  }

  private recordFocusLoss(arming: number | null): void {
    this.pendingLoss = null
    this.focusOutArming = arming
    this.supersedeGain()
  }

  private supersedeGain(): void {
    if (this.gain) {
      this.finishGain(new Error('terminal_focus_superseded'))
    }
  }
}
