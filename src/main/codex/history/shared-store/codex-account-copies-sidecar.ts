import { randomBytes } from 'node:crypto'
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { lstatOrNull } from './codex-account-copy-checks'

// Sync calls on purpose: sidecars are touched only on the copies cleanup's worker thread.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0
const NON_BLOCK = constants.O_NONBLOCK ?? 0
const SIDECAR_MODE = 0o600
const READ_CHUNK_BYTES = 64 * 1024

function isOwnRegularFile(stats: BigIntStats | null): stats is BigIntStats {
  return stats !== null && stats.isFile() && stats.nlink === 1n
}

function sameUnaliasedRegularFile(opened: BigIntStats, expected: BigIntStats): boolean {
  return (
    opened.isFile() &&
    opened.nlink === 1n &&
    opened.dev === expected.dev &&
    opened.ino === expected.ino
  )
}

/** `lstat` for a sidecar dotfile; null when missing or aliased (symlink or hard link). */
export function sidecarStats(path: string): BigIntStats | null {
  try {
    const stats = lstatOrNull(path)
    return isOwnRegularFile(stats) ? stats : null
  } catch {
    return null
  }
}

/** Removes a sidecar only when `lstat` confirms it is an unaliased regular file. */
export function unlinkSidecarFile(path: string): void {
  try {
    if (!isOwnRegularFile(lstatOrNull(path))) {
      return
    }
    unlinkSync(path)
  } catch {
    // Only a hint: missing or busy sidecars are ignored.
  }
}

// One buffer sized from the open file's size: chunks joined at the end would hold the notes twice.
function readUpTo(fd: number, size: number, maxBytes: number): string | null {
  // The spare byte finds the end, or more than `size` when the file grew.
  let buffer = Buffer.allocUnsafe(size + 1)
  let total = 0
  for (;;) {
    if (total === buffer.length) {
      const grown = Buffer.allocUnsafe(Math.min(total * 2, maxBytes + 1))
      buffer.copy(grown)
      buffer = grown
    }
    const want = Math.min(READ_CHUNK_BYTES, buffer.length - total)
    const bytesRead = readSync(fd, buffer, total, want, null)
    if (bytesRead === 0) {
      return buffer.toString('utf8', 0, total)
    }
    total += bytesRead
    if (total > maxBytes) {
      return null
    }
  }
}

/**
 * Reads an unaliased regular sidecar file up to `maxBytes` through a verified handle.
 * Returns null if missing, aliased, changed mid-open, or unreadable; removes it unread if oversized.
 */
export function readSidecarFile(path: string, maxBytes: number): string | null {
  try {
    const before = lstatOrNull(path)
    if (!isOwnRegularFile(before)) {
      return null
    }
    if (before.size > BigInt(maxBytes)) {
      unlinkSidecarFile(path)
      return null
    }
    const fd = openSync(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK)
    try {
      const opened = fstatSync(fd, { bigint: true })
      if (!sameUnaliasedRegularFile(opened, before) || opened.size > BigInt(maxBytes)) {
        return null
      }
      return readUpTo(fd, Number(opened.size), maxBytes)
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

/**
 * Writes a sidecar atomically through an exclusively created sibling temp file (`O_EXCL`).
 * Refuses to replace an existing symlink or hard-link alias at `target`.
 */
export function replaceSidecarFile(
  target: string,
  content: string,
  staged = `${target}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
): boolean {
  let created = false
  try {
    const existing = lstatOrNull(target)
    if (existing !== null && !isOwnRegularFile(existing)) {
      return false
    }
    const fd = openSync(
      staged,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW | NON_BLOCK,
      SIDECAR_MODE
    )
    created = true
    try {
      writeFileSync(fd, content)
    } finally {
      closeSync(fd)
    }
    renameSync(staged, target)
    return true
  } catch {
    if (created) {
      try {
        unlinkSync(staged)
      } catch {
        // Nothing staged.
      }
    }
    return false
  }
}

/**
 * Appends to an unaliased regular sidecar file, or creates it exclusively when absent.
 * Refuses symlinks, hard links, and mid-open inode swaps.
 */
export function appendSidecarFile(target: string, content: string): boolean {
  try {
    const before = lstatOrNull(target)
    if (before === null) {
      const fd = openSync(
        target,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW | NON_BLOCK,
        SIDECAR_MODE
      )
      try {
        writeFileSync(fd, content)
      } finally {
        closeSync(fd)
      }
      return true
    }
    if (!isOwnRegularFile(before)) {
      return false
    }
    const fd = openSync(target, constants.O_WRONLY | constants.O_APPEND | NO_FOLLOW | NON_BLOCK)
    try {
      const opened = fstatSync(fd, { bigint: true })
      if (!sameUnaliasedRegularFile(opened, before)) {
        return false
      }
      writeFileSync(fd, content)
      return true
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}
