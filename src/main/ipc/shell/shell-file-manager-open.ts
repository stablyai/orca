import { revealItemInFolder } from '../../reveal-item-in-folder'
import type { ShellOpenLocalPathResult } from '../../../shared/shell/opening/shell-open-types'
import { wslMountedDriveEntryPath } from '../../wsl/filesystem/wsl-mounted-drive-path'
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
    revealItemInFolder(target.path)
    return { ok: true }
  } catch {
    return { ok: false, reason: 'launch-failed' }
  }
}
