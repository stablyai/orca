import { isAbsolute, normalize, posix, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { statWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import type { ShellOpenLocalPathFailureReason } from '../../../shared/shell/opening/shell-open-types'
import { resolveWindowsPathAccess } from '../../windows/windows-path-access-host'
import { wslMountedDrivePath } from '../../wsl/filesystem/wsl-mounted-drive-path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../filesystem/access/automatic-load-path-text'
import { getAllowedRoots } from '../../filesystem/access/filesystem-allowed-roots'
import { isApprovedUncHost } from '../../filesystem/access/unc-host-approval'

export async function pathExists(pathValue: string): Promise<boolean> {
  try {
    await statWithoutArchiveLock(pathValue)
    return true
  } catch {
    return false
  }
}

async function isPermittedLocalUncTarget(
  targetPath: string,
  store?: RuntimeStore
): Promise<boolean> {
  if (isDeviceNamespacePath(targetPath)) {
    return false
  }
  if (!isNetworkSharePath(targetPath)) {
    return true
  }
  const host = extractUncShareHost(targetPath)
  if (host && isApprovedUncHost(host, store?.getSettings().allowedUncHosts)) {
    return true
  }
  if (!store) {
    return false
  }
  const resolvedTarget = resolve(targetPath)
  const roots = await getAllowedRoots(store)
  return roots.some((root) => isPathInsideOrEqual(root, resolvedTarget))
}

export async function validateLocalPathTarget(
  pathValue: string,
  // Injectable path rules allow checking Windows-only WSL UNC paths.
  pathApi: { normalize: (path: string) => string; isAbsolute: (path: string) => boolean } = {
    normalize,
    isAbsolute
  },
  store?: RuntimeStore
): Promise<{ ok: true; path: string } | { ok: false; reason: 'not-absolute' | 'not-found' }> {
  const normalizedPath = pathApi.normalize(pathValue)
  if (!pathApi.isAbsolute(normalizedPath)) {
    return { ok: false, reason: 'not-absolute' }
  }
  if (!(await isPermittedLocalUncTarget(normalizedPath, store))) {
    return { ok: false, reason: 'not-found' }
  }
  if (!(await pathExists(normalizedPath))) {
    return { ok: false, reason: 'not-found' }
  }
  return { ok: true, path: normalizedPath }
}

// Route by path owner, never the focused server; missing ownership must fail.
export function isLocallyOwned(ownerHostId: unknown): boolean {
  return (
    typeof ownerHostId === 'string' && parseRoutableExecutionHostId(ownerHostId)?.kind === 'local'
  )
}

/**
 * Resolve local paths or WSL-owner paths; refuse other owners. A WSL file on a mounted Windows drive
 * gets its drive path, since Windows can deny it through the share; `sharePath` is then its share form.
 */
export async function resolveOwnedPathTarget(
  pathValue: string,
  ownerHostId: unknown,
  store?: RuntimeStore,
  drivePathOf = wslMountedDrivePath
): Promise<
  | { ok: true; path: string; sharePath?: string }
  | { ok: false; reason: ShellOpenLocalPathFailureReason }
> {
  if (isLocallyOwned(ownerHostId)) {
    return validateLocalPathTarget(pathValue, { normalize, isAbsolute }, store)
  }
  const access = await resolveWindowsPathAccess(ownerHostId)
  if (!access) {
    return { ok: false, reason: 'remote-runtime-unsupported' }
  }
  const sharePath = access.toWindows(pathValue)
  if (!sharePath) {
    return { ok: false, reason: 'not-absolute' }
  }
  const drivePath = await drivePathOf(posix.normalize(pathValue), access.wslDistro)
  const drive = drivePath ? await validateLocalPathTarget(drivePath, win32, store) : null
  return drive?.ok ? { ...drive, sharePath } : validateLocalPathTarget(sharePath, win32, store)
}

/** The path of a `file:` URI on this computer; null for other schemes and remote hosts. */
export function localFileUriPath(rawUri: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(rawUri)
  } catch {
    return null
  }
  if (parsed.protocol !== 'file:' || (parsed.hostname && parsed.hostname !== 'localhost')) {
    return null
  }
  try {
    const filePath = fileURLToPath(parsed)
    // Four-slash URIs like `file:////host/share` have an empty URL hostname yet resolve to a UNC share.
    if (isDeviceNamespacePath(filePath) || isNetworkSharePath(filePath)) {
      return null
    }
    return filePath
  } catch {
    return null
  }
}
