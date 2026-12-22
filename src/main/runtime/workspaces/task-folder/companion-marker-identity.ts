/** Compares only the inode of a `dev:ino` marker stamp: st_dev changes across reboots and remounts. */
export function companionMarkerInodeMatches(stored: string, ino: number): boolean {
  return stored.slice(stored.lastIndexOf(':') + 1) === `${ino}`
}
