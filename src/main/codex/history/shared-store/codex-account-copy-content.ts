import { type BigIntStats, closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { COMPRESSED_ROLLOUT_SUFFIX } from '../rollouts/codex-rollout-compressed-twin'

// Sync reads on purpose: this runs on the copies cleanup's own worker thread.
const CHUNK_BYTES = 1024 * 1024
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0
// One pair for every compare on this thread: compares run one at a time.
const mine = Buffer.allocUnsafe(CHUNK_BYTES)
const other = Buffer.allocUnsafe(CHUNK_BYTES)

/** `changed`: an opened file isn't the one lstat saw (swapped or written since). */
export type CompareResult = 'holds' | 'differs' | 'changed'

// The opened file must be the inode lstat saw, unchanged, so the bytes read are that file's.
function openAs(path: string, expected: BigIntStats): number | null {
  const fd = openSync(path, constants.O_RDONLY | NO_FOLLOW)
  let matches = false
  try {
    const opened = fstatSync(fd, { bigint: true })
    matches =
      opened.dev === expected.dev &&
      opened.ino === expected.ino &&
      opened.size === expected.size &&
      opened.mtimeNs === expected.mtimeNs
  } finally {
    if (!matches) {
      closeSync(fd)
    }
  }
  return matches ? fd : null
}

// Charges each read as it lands, so one that throws later can't leave bytes uncounted.
function readFully(fd: number, buffer: Buffer, position: number, spent: { bytes: number }): number {
  let filled = 0
  while (filled < buffer.length) {
    const read = readSync(fd, buffer, filled, buffer.length - filled, position + filled)
    if (read === 0) {
      break
    }
    filled += read
    spent.bytes += read
  }
  return filled
}

/**
 * Whether every byte of the copy is at the start of the original, reading both whole through
 * handles bound to the lstat results given. Both plain or both `.zst`, never decoded: a plain
 * copy may be a prefix the original grew past, a `.zst` copy must be identical.
 */
export function originalHoldsCopy(
  copy: string,
  copyStats: BigIntStats,
  original: string,
  originalStats: BigIntStats,
  /** Counts the bytes actually read: a compare that stops early spends only those. */
  read: { bytes: number } = { bytes: 0 }
): CompareResult {
  const size = copyStats.size
  if (
    copy.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
      ? originalStats.size !== size
      : originalStats.size < size
  ) {
    return 'differs'
  }
  const ours = openAs(copy, copyStats)
  if (ours === null) {
    return 'changed'
  }
  try {
    const theirs = openAs(original, originalStats)
    if (theirs === null) {
      return 'changed'
    }
    try {
      const total = Number(size)
      for (let position = 0; position < total; position += CHUNK_BYTES) {
        const want = Math.min(CHUNK_BYTES, total - position)
        const a = readFully(ours, mine.subarray(0, want), position, read)
        const b = readFully(theirs, other.subarray(0, want), position, read)
        if (a !== want || b !== want) {
          return 'changed'
        }
        if (!mine.subarray(0, want).equals(other.subarray(0, want))) {
          return 'differs'
        }
      }
      return 'holds'
    } finally {
      closeSync(theirs)
    }
  } finally {
    closeSync(ours)
  }
}
