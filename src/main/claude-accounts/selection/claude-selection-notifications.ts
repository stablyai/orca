import type { ClaudeSelectionOutcome } from './claude-account-selection-sync'

export class ClaudeSelectionNotifications {
  private readonly selectionListeners = new Set<
    (committed: () => boolean, details?: { automatic?: boolean }) => void
  >()
  /** Bumped whenever the saved selection settles: taken effect, or failed and restored. */
  private selectionRevision = 0
  /** A select or remove is running, so the saved selection may not have taken effect yet. */
  private selectionPending = false
  /** True while the active selection change is an automatic host switch. */
  private selectionAutomatic = false
  /** A check found the selection pending and stood down; whatever settles it rechecks. */
  private selectionRecheckOwed = false
  /** A failed change could not restore the earlier selection either: no check may act on what is
   *  saved until a later change settles. */
  private selectionRouteUnknown = false
  /** Called once a select, or a remove of the selected account, reaches new launches, whichever
   *  client made it, and again when a select fails and the earlier selection is restored. The account
   *  may be the same again. `committed` is false while another select or remove runs (whose end then
   *  tells listeners again) and once a later selection takes effect. */
  onSelectionApplied(
    listener: (committed: () => boolean, details?: { automatic?: boolean }) => void
  ): () => void {
    this.selectionListeners.add(listener)
    return () => void this.selectionListeners.delete(listener)
  }

  async trackSelection<T>(change: () => Promise<T>, automatic = false): Promise<T> {
    this.selectionPending = true
    this.selectionAutomatic = automatic
    try {
      return await change()
    } finally {
      // It failed before saving anything (a restore settles itself): nothing moved.
      if (this.selectionPending && !this.selectionRouteUnknown) {
        this.selectionSettled('unchanged')
      }
      this.selectionAutomatic = false
    }
  }

  /** `moved`: the saved selection changed for new launches (or a failed change restored it). */
  selectionSettled(outcome: ClaudeSelectionOutcome): void {
    if (outcome === 'unknown') {
      // Stays pending: every check stands down until a later change settles and tells them again.
      this.selectionRouteUnknown = this.selectionRecheckOwed = true
      this.selectionRevision += 1
      return
    }
    const automatic = this.selectionAutomatic && !this.selectionRecheckOwed
    this.selectionPending = this.selectionAutomatic = this.selectionRouteUnknown = false
    if (outcome === 'moved') {
      this.selectionRevision += 1
    } else if (!this.selectionRecheckOwed) {
      return
    }
    this.selectionRecheckOwed = false
    const revision = this.selectionRevision
    const committed = () => {
      if (this.selectionPending) {
        this.selectionRecheckOwed = true
        return false
      }
      return this.selectionRevision === revision
    }
    const details = automatic ? { automatic: true } : undefined
    for (const listener of this.selectionListeners) {
      try {
        listener(committed, details)
      } catch (error) {
        console.warn('[claude-accounts] A selection listener failed:', error)
      }
    }
  }
}
