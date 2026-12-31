import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'

/** A committed page load awaiting its first history write; titleless pages only get one on settle. */
export function createPendingHistoryVisit() {
  let pending = false
  let seenRevision: number | null = null
  return {
    observe({ kind, navigationRevision, replacedEntry }: BrowserGuestMetadata): void {
      // A commit during a metadata refresh arrives only as a snapshot with a newer navigation revision.
      const committedDuringRefresh =
        kind === 'snapshot' &&
        seenRevision !== null &&
        seenRevision !== navigationRevision &&
        !replacedEntry
      seenRevision = navigationRevision
      if (kind === 'navigation' || committedDuringRefresh) {
        pending = true
      }
    },
    clear(): void {
      pending = false
    },
    forgetGuest(): void {
      pending = false
      seenRevision = null
    },
    take(): boolean {
      const taken = pending
      pending = false
      return taken
    }
  }
}
