import type { SnapshotFreshness } from '../state'

/** Mirrored terminal tab id → the host snapshot that was latest when the host took this client's view pick. */
const acceptedPicks = new Map<
  string,
  Pick<SnapshotFreshness, 'publicationEpoch' | 'snapshotVersion'>
>()

export function markViewModePickAccepted(
  terminalTabId: string,
  freshness: Pick<SnapshotFreshness, 'publicationEpoch' | 'snapshotVersion'>
): void {
  acceptedPicks.set(terminalTabId, freshness)
}

export function forgetViewModePick(terminalTabId: string): void {
  acceptedPicks.delete(terminalTabId)
}

/** True once a snapshot newer than the accepted pick arrives: the host's view then wins, even if another client's switch did. */
export function hostAnswersViewModePick(
  terminalTabId: string,
  snapshot: Pick<SnapshotFreshness, 'publicationEpoch' | 'snapshotVersion'>
): boolean {
  const accepted = acceptedPicks.get(terminalTabId)
  if (
    !accepted ||
    (snapshot.publicationEpoch === accepted.publicationEpoch &&
      snapshot.snapshotVersion <= accepted.snapshotVersion)
  ) {
    return false
  }
  acceptedPicks.delete(terminalTabId)
  return true
}
