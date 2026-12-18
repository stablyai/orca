import { isAbsolute, normalize, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { statWithoutArchiveLock } from '../../filesystem/asar-transparent-fs'
import type { ShellOpenLocalPathFailureReason } from '../../../shared/shell/opening/shell-open-types'
import { resolveWindowsPathAccess } from '../../windows/windows-path-access-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../filesystem/access/automatic-load-path-text'
import { getAllowedRoots } from '../filesystem/access/filesystem-allowed-roots'
import { isApprovedUncHost } from '../filesystem/access/unc-host-approval'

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

/** External editors use the distro share to choose the WSL remote. */
export async function resolveOwnedPathTarget(
  pathValue: string,
  ownerHostId: unknown,
  store: RuntimeStore | undefined,
  target: 'shell' | 'editor'
): Promise<{ ok: true; path: string } | { ok: false; reason: ShellOpenLocalPathFailureReason }> {
  if (isLocallyOwned(ownerHostId)) {
    return validateLocalPathTarget(pathValue, { normalize, isAbsolute }, store)
  }
  const access = await resolveWindowsPathAccess(ownerHostId)
  if (!access) {
    return { ok: false, reason: 'remote-runtime-unsupported' }
  }
  const uncPath = access.toWindows(pathValue)
  if (!uncPath) {
    return { ok: false, reason: 'not-absolute' }
  }
  const drivePath = target === 'shell' ? toWindowsWslDrivePath(pathValue) : null
  return validateLocalPathTarget(drivePath ?? uncPath, win32, store)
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
