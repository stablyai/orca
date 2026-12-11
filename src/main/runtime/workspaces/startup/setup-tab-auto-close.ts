import { createSetupCompletionScanner } from '../../orchestration/workers/launch/setup-completion-signal'

export type SetupTabAutoCloseHost = {
  /** Read live, so turning the setting off mid-setup keeps the tab. */
  isEnabled: () => boolean
  subscribeToData: (ptyId: string, listener: (data: string) => void) => () => void
  readRecentOutput: (ptyId: string) => string | undefined
  /** The user typed into the terminal, so the tab is theirs now. */
  hasUserDrivenInput: (ptyId: string) => boolean
  /** Applies the tab guards (pinned, split, alone) and closes the tab; it may refuse. */
  closeSetupTab: (ptyId: string) => Promise<unknown>
}

type Armed = { release: () => void }

/**
 * Closes a Setup tab once its observed setup prints exit 0. It never reads or clears the token
 * map a worker's `waitForSetupTerminalCompletion` reads, so it cannot starve that waiter.
 */
export class SetupTabAutoClose {
  private readonly armed = new Map<string, Armed>()

  constructor(private readonly host: SetupTabAutoCloseHost) {}

  /**
   * `deferToWaiter`: a caller will `waitForSetupTerminalCompletion` this PTY, so closing waits for
   * `onWaiterSettled`; closing earlier would make that waiter's handle stale.
   */
  arm(ptyId: string, completionToken: string, options: { deferToWaiter?: boolean } = {}): void {
    if (!this.host.isEnabled()) {
      return
    }
    this.forget(ptyId)
    if (options.deferToWaiter) {
      this.armed.set(ptyId, { release: () => {} })
      return
    }
    const scanner = createSetupCompletionScanner(completionToken, (exitCode) =>
      this.settle(ptyId, exitCode)
    )
    const unsubscribe = this.host.subscribeToData(ptyId, scanner.scan)
    this.armed.set(ptyId, { release: unsubscribe })
    // Setup can finish before this subscribes, on fast local worktrees.
    const replay = this.host.readRecentOutput(ptyId)
    if (replay) {
      scanner.scan(replay)
    }
  }

  /** The setup waiter resolved; a null code (the shell exited, no marker) never closes. */
  onWaiterSettled(ptyId: string, exitCode: number | null): void {
    if (this.armed.has(ptyId)) {
      this.settle(ptyId, exitCode)
    }
  }

  forget(ptyId: string): void {
    this.armed.get(ptyId)?.release()
    this.armed.delete(ptyId)
  }

  private settle(ptyId: string, exitCode: number | null): void {
    this.forget(ptyId)
    if (exitCode !== 0 || !this.host.isEnabled() || this.host.hasUserDrivenInput(ptyId)) {
      return
    }
    void this.host.closeSetupTab(ptyId).catch((error: unknown) => {
      console.warn('[setup-auto-close] kept the Setup tab open:', error)
    })
  }
}
