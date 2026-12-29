import { closeSync, fsyncSync, openSync } from 'node:fs'

/** Probe actual directory-fsync support instead of assuming it from the OS. */
export function directoryFsyncSupported(directory: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(directory, 'r')
    fsyncSync(fd)
    return true
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}
