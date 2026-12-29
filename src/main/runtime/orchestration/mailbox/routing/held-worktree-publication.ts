import type { SleepingMailChange } from '#shared/workspace/lifecycle/sleeping-mail-change'
import type { SleptMailboxWake } from './slept-mailbox-wake'

/** Tells the window which workspaces hold mail for a sleeper: the whole set once, then only what changed. */
export class HeldWorktreePublication {
  private publishedVersion = -1
  private queued = false
  /** The window refused the last send; nothing more is built until it asks for the whole set again. */
  private refused = false

  constructor(
    private readonly wake: Pick<
      SleptMailboxWake,
      'heldVersion' | 'heldWorkspaces' | 'heldWorktrees'
    >,
    private readonly send: (change: SleepingMailChange) => boolean | void | undefined
  ) {}

  /** At most once per tick. */
  publish(): void {
    if (this.queued) {
      return
    }
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      this.sendChanges()
    })
  }

  private sendChanges(): void {
    if (this.refused) {
      return
    }
    const wake = this.wake
    const full = this.publishedVersion === -1
    if (!full && this.publishedVersion === wake.heldVersion) {
      return
    }
    this.publishedVersion = wake.heldVersion
    const change = wake.heldWorkspaces.takeChanges()
    const changed = change.held.length > 0 || change.released.length > 0
    const delivered = full
      ? this.send({ worktreeIds: wake.heldWorktrees() })
      : changed && this.send(change)
    if (delivered === false && (full || changed)) {
      // The window dropped it; its recovery (load finished, reload cancelled, resubscribe) asks for the whole set.
      this.publishedVersion = -1
      this.refused = true
    }
  }

  /** The next publication sends the whole set, for a window that (re)loaded. */
  reset(): void {
    this.publishedVersion = -1
  }

  /** Sends the whole held set again, for a window that may have missed changes. */
  resend(): void {
    this.refused = false
    this.reset()
    this.publish()
  }
}
