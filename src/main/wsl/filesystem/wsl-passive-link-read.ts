/**
 * A `C:` path can lead into a distro through a link, which the path's own guard doesn't see: any
 * realpath or stat of it would start the distro. Reads that aren't a click look at the links first.
 */
import { readlink } from 'node:fs/promises'
import { dirname, join, parse, resolve, sep } from 'node:path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  blockedWslDistroForPath,
  passiveWslRead,
  wslBlockedDistroError
} from './wsl-unc-access-gate'
import { wslMappedDriveDistroForPath } from './wsl-mapped-drive-last-known-read'

const MAX_LINKS = 40

/** `path` with its first link replaced by that link's target; null when no part of it is a link. */
async function followFirstLink(path: string): Promise<string | null> {
  const { root } = parse(path)
  const parts = path.slice(root.length).split(sep).filter(Boolean)
  let prefix = root
  for (const [index, part] of parts.entries()) {
    prefix = join(prefix, part)
    const target = await readlink(prefix).catch(() => null)
    if (target !== null) {
      const rest = parts.slice(index + 1)
      return parseWslUncPath(target)
        ? [target, ...rest].join('\\')
        : resolve(dirname(prefix), target, ...rest)
    }
  }
  return null
}

/** Where a passive read of `path` would enter a distro that isn't confirmed running, and its refusal. */
export async function passiveReadBlockedByLink(
  path: string
): Promise<{ target: string; refusal: Error } | null> {
  const passive = passiveWslRead()
  if (process.platform !== 'win32' || !passive) {
    return null
  }
  let current: string | null = path
  for (let links = 0; current !== null && links < MAX_LINKS; links += 1) {
    if (parseWslUncPath(current) || wslMappedDriveDistroForPath(current)) {
      const blocked = await blockedWslDistroForPath(current)
      return blocked && { target: current, refusal: wslBlockedDistroError(blocked, passive) }
    }
    current = await followFirstLink(current)
  }
  return null
}

export async function assertPassiveReadEntersNoStoppedDistro(path: string): Promise<void> {
  const blocked = await passiveReadBlockedByLink(path)
  if (blocked) {
    throw blocked.refusal
  }
}
