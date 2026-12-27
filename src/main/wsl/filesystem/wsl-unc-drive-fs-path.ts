/**
 * WSL refuses Windows file access to its drive mounts over UNC: `\\wsl.localhost\<d>\mnt\c\x`
 * answers EPERM (WSL 2.7). The same folder opens through its drive path, `C:\x`.
 */
import { realpathWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'

// The namespaced `\\?\UNC\` spelling too, which parseWslUncPath also reads.
const WSL_UNC_PREFIX = /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?(?:wsl\.localhost|wsl\$)[\\/][^\\/]+/i
const DRIVE_PATH = /^([A-Za-z]):(?:[\\/](.*))?$/

/** The drive path Windows opens for a UNC path into a distro's drive mount; null for any other. */
export function wslUncDriveFsPath(
  path: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'win32') {
    return null
  }
  const info = parseWslUncPath(path)
  return info ? toWindowsWslDrivePath(info.linuxPath) : null
}

/** The path to hand to fs: the drive path for a UNC drive-mount path, else `path` itself. */
export function windowsFsPath(path: string, platform: NodeJS.Platform = process.platform): string {
  return wslUncDriveFsPath(path, platform) ?? path
}

/**
 * `windowsFsPath`, also for a drive mount spelled with an uppercase letter (`\mnt\C`): the
 * bridge's movable test treats it as a drive mount case-insensitively, so it must map to `C:\`
 * too, never fall back to the share. Host-side search and watching read drive mounts through this.
 */
export function windowsFsPathAnyDriveCase(
  path: string,
  platform: NodeJS.Platform = process.platform
): string {
  const folded = path.replace(
    /^([\\/]{2}(?:[?.][\\/]UNC[\\/])?(?:wsl\.localhost|wsl\$)[\\/][^\\/]+[\\/]mnt[\\/])([A-Z])(?=[\\/]|$)/i,
    (_match, prefix: string, letter: string) => `${prefix}${letter.toLowerCase()}`
  )
  return wslUncDriveFsPath(folded, platform) ?? path
}

/**
 * realpath that resolves a UNC drive-mount path through its drive and answers in the caller's UNC
 * spelling, so allow-list checks against UNC roots are unchanged.
 */
export async function realpathAcrossWslDriveMount(
  path: string,
  deps: { realpath: (path: string) => Promise<string>; platform: NodeJS.Platform } = {
    realpath: realpathWithoutArchiveLock,
    platform: process.platform
  }
): Promise<string> {
  const drive = wslUncDriveFsPath(path, deps.platform)
  if (!drive) {
    return deps.realpath(path)
  }
  const real = await deps.realpath(drive)
  const prefix = WSL_UNC_PREFIX.exec(path)?.[0]
  const match = DRIVE_PATH.exec(real)
  // A junction off the drive keeps its own spelling; authorization judges it as it is.
  if (!prefix || !match) {
    return real
  }
  const tail = match[2] ? `\\${match[2].replace(/\//g, '\\')}` : ''
  return `${prefix.replace(/\//g, '\\')}\\mnt\\${match[1].toLowerCase()}${tail}`
}
