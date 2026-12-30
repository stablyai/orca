import type { ClaudeSelectionOutcome } from './claude-account-selection-sync'

export class ClaudeSelectionNotifications {
  private readonly selectionListeners = new Set<(committed: () => boolean) => void>()
  /** Bumped whenever the saved selection settles: taken effect, or failed and restored. */
  private selectionRevision = 0
  /** A select or remove is running, so the saved selection may not have taken effect yet. */
  private selectionPending = false
  /** A check found the selection pending and stood down; whatever settles it rechecks. */
  private selectionRecheckOwed = false
  /** A failed change could not restore the earlier selection either: no check may act on what is
   *  saved until a later change settles. */
  private selectionRouteUnknown = false
  /** Called once a select, or a remove of the selected account, reaches new launches, whichever
   *  client made it, and again when a select fails and the earlier selection is restored. The account
   *  may be the same again. `committed` is false while another select or remove runs (whose end then
   *  tells listeners again) and once a later selection takes effect. */
  onSelectionApplied(listener: (committed: () => boolean) => void): () => void {
    this.selectionListeners.add(listener)
    return () => {
      this.selectionListeners.delete(listener)
    }
  }

  private newLaunchOnly = false
  async track<T>(change: () => Promise<T>, newLaunchOnly = false): Promise<T> {
    this.newLaunchOnly = newLaunchOnly
    this.selectionPending = true
    try {
      return await change()
    } finally {
      // It failed before saving anything (a restore settles itself): nothing moved.
      if (this.selectionPending && !this.selectionRouteUnknown) {
        this.settled('unchanged')
      }
      this.newLaunchOnly = false
    }
  }

  settled(outcome: ClaudeSelectionOutcome): void {
    if (outcome === 'unknown') {
      // Stays pending: every check stands down until a later change settles and tells them again.
      this.selectionRouteUnknown = true
      this.selectionRevision += 1
      this.selectionRecheckOwed = true
      return
    }
    this.selectionPending = false
    this.selectionRouteUnknown = false
    // A launch that restored the selection moved nothing, so earlier checks still hold.
    const moved = outcome === 'moved' || (outcome === 'restored' && !this.newLaunchOnly)
    if (moved) {
      this.selectionRevision += 1
    } else if (!this.selectionRecheckOwed) {
      // Nothing changed and no check stood down: earlier notifications stay committed.
      return
    }
    this.selectionRecheckOwed = false
    // Returning for a new launch must not release idle chats on another account.
    if (this.newLaunchOnly && moved) {
      return
    }
    const revision = this.selectionRevision
    const committed = () => {
      if (this.selectionRevision !== revision) {
        return false
      }
      if (this.selectionPending) {
        this.selectionRecheckOwed = true
        return false
      }
      return true
    }
    for (const listener of this.selectionListeners) {
      try {
        listener(committed)
      } catch (error) {
        console.warn('[claude-accounts] A selection listener failed:', error)
      }
    }
  }
}
