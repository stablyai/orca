import { shell } from 'electron'
import type { ShellOpenLocalPathResult } from '#shared/shell/opening/shell-open-types'
import { openPathWithSystemDefault } from '../../system-default-open-path'
import { wslMountedDriveEntryPath } from '../../wsl/filesystem/wsl-mounted-drive-path'
import { inspectLinkedFile } from './linked-file-inspection'
import type { ShellCorePort } from './shell-core-port'
import { resolveOwnedPathTarget } from './shell-owned-path-target'

export async function openInFileManager(
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  pathValue: string,
  ownerHostId: unknown
): Promise<ShellOpenLocalPathResult> {
  const target = await resolveOwnedPathTarget(
    pathValue,
    ownerHostId,
    core,
    wslMountedDriveEntryPath
  )
  if (!target.ok) {
    return target
  }
  try {
    shell.showItemInFolder(target.path)
    return { ok: true }
  } catch {
    return { ok: false, reason: 'launch-failed' }
  }
}

export async function openDirectoryInFileManager(
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  pathValue: string,
  ownerHostId: unknown
): Promise<ShellOpenLocalPathResult> {
  const target = await resolveOwnedPathTarget(pathValue, ownerHostId, core)
  if (!target.ok) {
    return target
  }
  if (!target.isDirectory) {
    return { ok: false, reason: 'not-found' }
  }
  try {
    // Bundles such as `.app` or `.pkg` are directories the OS launches; reveal them instead of running.
    const action = await inspectLinkedFile(target.path)
    if (action !== 'open') {
      shell.showItemInFolder(target.path)
      return { ok: true }
    }
    const errorMessage = await openPathWithSystemDefault(target.path)
    return errorMessage.length === 0 ? { ok: true } : { ok: false, reason: 'launch-failed' }
  } catch {
    return { ok: false, reason: 'launch-failed' }
  }
}
