import { randomBytes } from 'node:crypto'
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { lstatOrNull } from './codex-account-copy-checks'

// Sync calls on purpose: sidecars are touched only on the copies cleanup's worker thread.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0
const SIDECAR_MODE = 0o600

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
    const fd = openSync(path, constants.O_RDONLY | NO_FOLLOW)
    try {
      const opened = fstatSync(fd, { bigint: true })
      if (!sameUnaliasedRegularFile(opened, before) || opened.size > BigInt(maxBytes)) {
        return null
      }
      return readFileSync(fd, 'utf8')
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
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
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
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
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
    const fd = openSync(target, constants.O_WRONLY | constants.O_APPEND | NO_FOLLOW)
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
