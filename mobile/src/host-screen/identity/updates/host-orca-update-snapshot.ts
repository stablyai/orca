import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'

/** The version the computer's updater offers, has downloading or has ready, if any. */
export function offeredOrcaVersion(snapshot: RemoteServerUpdaterSnapshot | null): string | null {
  const status = snapshot?.status
  return status?.state === 'available' ||
    status?.state === 'downloading' ||
    status?.state === 'downloaded'
    ? status.version
    : null
}

const downloadedPercent = ({ status }: RemoteServerUpdaterSnapshot): number | null =>
  status.state === 'downloading' ? status.percent : null

/** Two reads of the computer's updater that would show the same row. */
function sameSnapshot(
  a: RemoteServerUpdaterSnapshot | null,
  b: RemoteServerUpdaterSnapshot
): boolean {
  return (
    a !== null &&
    a.appVersion === b.appVersion &&
    a.runtimeId === b.runtimeId &&
    a.support.automatic === b.support.automatic &&
    a.support.installMode === b.support.installMode &&
    a.support.reason === b.support.reason &&
    a.status.state === b.status.state &&
    offeredOrcaVersion(a) === offeredOrcaVersion(b) &&
    downloadedPercent(a) === downloadedPercent(b)
  )
}

const delayed = (snapshot: RemoteServerUpdaterSnapshot): boolean =>
  snapshot.status.state === 'not-available' && snapshot.status.delayedUpdate !== undefined

/** What a new read changes: the row, only the computer's own update steps (no list shows those), or nothing. */
export function snapshotChange(
  before: RemoteServerUpdaterSnapshot | null,
  after: RemoteServerUpdaterSnapshot
): 'row' | 'steps' | null {
  if (before === null || !sameSnapshot(before, after)) {
    return 'row'
  }
  return delayed(before) === delayed(after) &&
    before.support.manualOnly === after.support.manualOnly
    ? null
    : 'steps'
}

/** Identity of one followed update: compared by reference, never read. */
export type SnapshotReadOwner = Record<string, never>

// Updater status reads per computer in use: the newest one started so far, and the newest shown.
const snapshotReads = new WeakMap<SnapshotReadOwner, { started: number; shown: number }>()

/** Numbers a status read, so a slower older one can't replace what a newer one already showed. */
export function startSnapshotRead(owner: SnapshotReadOwner): number {
  const reads = snapshotReads.get(owner) ?? { started: 0, shown: 0 }
  reads.started += 1
  snapshotReads.set(owner, reads)
  return reads.started
}

/** True once for the newest read to land; an older one landing later is dropped. */
export function claimSnapshotRead(owner: SnapshotReadOwner, readNumber: number): boolean {
  const reads = snapshotReads.get(owner)
  if (!reads || readNumber <= reads.shown) {
    return false
  }
  reads.shown = readNumber
  return true
}
