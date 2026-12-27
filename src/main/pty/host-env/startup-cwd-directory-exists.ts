import { stat } from 'node:fs/promises'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { wslUncDirectoryExistsAsync } from '../../wsl/filesystem/unc-path-access'
import { wslMappedDriveDistroForPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineSubjectOfStartFolder } from '../../wsl/host-lifecycle/wsl-bridge-offline'

export async function probeLocalStartupCwdDirectory(path: string): Promise<boolean | null> {
  // The spawn refuses an offline project's folder; never open it to look.
  if (wslBridgeOfflineSubjectOfStartFolder(path)) {
    return true
  }
  // A drive mapped into a stopped distro boots it on a stat; the provider's hold decides instead.
  if (wslMappedDriveDistroForPath(path) && (await blockedWslDistroForPath(path))) {
    return true
  }
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    // Saved-folder correction and recovered-path relocation require proof of absence.
    return error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ? false
      : null
  }
}

export function probeRecoveredStartupCwdDirectory(path: string): Promise<boolean | null> {
  return isWslUncPath(path) ? wslUncDirectoryExistsAsync(path) : probeLocalStartupCwdDirectory(path)
}
