import type { Stats } from 'node:fs'

/** Same size and, where the filesystem reports them, the same inode and device. */
export function isSameLocalFile(opened: Stats, seen: Stats): boolean {
  return (
    opened.size === seen.size &&
    (seen.ino === 0 || opened.ino === 0 || opened.ino === seen.ino) &&
    (seen.dev === 0 || opened.dev === 0 || opened.dev === seen.dev)
  )
}
