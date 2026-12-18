export type KeptReason =
  | 'differs'
  | 'open'
  | 'linked'
  | 'missing_original'
  | 'changed'
  | 'error'
  // The ~/.codex original (or the copy) is compressed: kept, never decoded to compare.
  | 'compressed'
  // A Codex holds the thread's writer lock, or the locks couldn't be held.
  | 'busy'

export type CopiesTally = Record<KeptReason, number> & {
  /** Deleted once ~/.codex was shown to hold every byte. */
  deleted: number
  bytesReclaimed: number
  /** Linked back from the trash because a check after the move failed. */
  restored: number
  deferred: number
  /** Homes on a network volume, or one that can't be told: every copy stays. */
  stuckNetworkVolume: number
  /** Homes whose (or whose originals') volume has coarse timestamps (HFS+, FAT): every copy stays. */
  stuckVolumeType: number
}

const TALLY_KEYS = [
  'deleted',
  'bytesReclaimed',
  'restored',
  'deferred',
  'stuckNetworkVolume',
  'stuckVolumeType',
  'differs',
  'open',
  'linked',
  'missing_original',
  'changed',
  'error',
  'compressed',
  'busy'
] as const satisfies readonly (keyof CopiesTally)[]

export function emptyTally(): CopiesTally {
  return {
    deleted: 0,
    bytesReclaimed: 0,
    restored: 0,
    deferred: 0,
    stuckNetworkVolume: 0,
    stuckVolumeType: 0,
    differs: 0,
    open: 0,
    linked: 0,
    missing_original: 0,
    changed: 0,
    error: 0,
    compressed: 0,
    busy: 0
  }
}

export function addTally(into: CopiesTally, from: CopiesTally): void {
  for (const key of TALLY_KEYS) {
    into[key] += from[key]
  }
}
