/**
 * A `C:` path can lead into a distro through a link, which the path's own guard doesn't see: any
 * realpath or stat of it would start the distro. Reads that aren't a click look at the links first.
 */
import { readlink } from 'node:fs/promises'
import { dirname, join, parse, resolve, sep, win32 } from 'node:path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../filesystem/access/automatic-load-path-text'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  blockedWslDistroForPath,
  passiveWslRead,
  wslBlockedDistroError
} from './wsl-unc-access-gate'
import { wslMappedDriveDistroForPath } from './wsl-mapped-drive-last-known-read'
import { wslUncDriveFsPath } from './wsl-unc-drive-fs-path'

// Windows follows at most 63 links. A longer chain or a loop is left to the read, which fails as before.
const MAX_LINKS = 64
// A drive mounted in a folder links to this; it names a local volume only.
const LOCAL_VOLUME = /^\\\\\?\\Volume\{/i
const NOT_A_LINK_MS = 10_000
const NOT_A_LINK_MAX = 2_000
const notALinkUntil = new Map<string, number>()

/** The link's target, `none` when `path` isn't a link, `missing` when nothing is there. */
async function linkAt(path: string): Promise<{ target: string } | 'none' | 'missing'> {
  if ((notALinkUntil.get(path) ?? 0) > performance.now()) {
    return 'none'
  }
  try {
    return { target: await readlink(path) }
  } catch (error) {
    if (isENOENT(error)) {
      return 'missing'
    }
    if (notALinkUntil.size >= NOT_A_LINK_MAX) {
      notALinkUntil.clear()
    }
    notALinkUntil.set(path, performance.now() + NOT_A_LINK_MS)
    return 'none'
  }
}

/** `path` with its first link replaced by that link's target; null when no part of it is a link. */
async function followFirstLink(path: string): Promise<string | null> {
  const { root } = parse(path)
  const parts = path.slice(root.length).split(sep).filter(Boolean)
  let prefix = root
  for (const [index, part] of parts.entries()) {
    prefix = join(prefix, part)
    const link = await linkAt(prefix)
    if (link === 'missing') {
      return null
    }
    if (link !== 'none') {
      const rest = parts.slice(index + 1)
      return /^[\\/]{2}/.test(link.target)
        ? win32.resolve(link.target, ...rest)
        : resolve(dirname(prefix), link.target, ...rest)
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
      if (blocked) {
        return { target: current, refusal: wslBlockedDistroError(blocked, passive) }
      }
      // A running distro's drive mount opens through the drive, whose links Windows follows.
      current = wslUncDriveFsPath(current)
      continue
    }
    const local: string = current.replace(/^\\\\[?.]\\(?=[a-z]:)/i, '')
    // Any other share is never touched from here: only its own access rule may allow that.
    if (isNetworkSharePath(local) || (isDeviceNamespacePath(local) && !LOCAL_VOLUME.test(local))) {
      return null
    }
    current = await followFirstLink(local)
  }
  return null
}

export async function assertPassiveReadEntersNoStoppedDistro(path: string): Promise<void> {
  const blocked = await passiveReadBlockedByLink(path)
  if (blocked) {
    throw blocked.refusal
  }
}
