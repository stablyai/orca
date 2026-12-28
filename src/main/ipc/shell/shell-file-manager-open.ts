import { shell } from 'electron'
import type { ShellOpenLocalPathResult } from '../../../shared/shell/opening/shell-open-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { wslMountedDriveEntryPath } from '../../wsl/filesystem/wsl-mounted-drive-path'
import { resolveOwnedPathTarget } from './shell-owned-path-target'

export async function openInFileManager(
  store: RuntimeStore,
  pathValue: string,
  ownerHostId: unknown
): Promise<ShellOpenLocalPathResult> {
  const target = await resolveOwnedPathTarget(
    pathValue,
    ownerHostId,
    store,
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
