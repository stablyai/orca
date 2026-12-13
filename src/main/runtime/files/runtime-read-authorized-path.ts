import type { RuntimeStore } from '../construction/runtime-store-contract'
import { isPathOutsideAllowedDirectoriesError } from '../../../shared/file-access/local-file-access'
import { resolveAuthorizedPath } from '../../ipc/filesystem/access/filesystem-auth'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../../ipc/filesystem/access/automatic-load-path-text'
import { resolveProjectFolderLinkPath } from '../../ipc/shell/project-folder-link-path'
import { isWindowsReservedDeviceName } from '../../filesystem/windows-entry-name'
import { assertWslBridgePathOnline } from '../../wsl/filesystem/wsl-unc-access-gate'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'

/**
 * Authorizes a runtime read: tries normal workspace authorization first, then falls back to a
 * symlink whose own link sits inside a registered project/folder root (matching desktop's
 * project-folder-link rule). Excludes floating workspace, chat scratch, device paths, and shares.
 */
export async function resolveRuntimeReadAuthorizedPath(
  targetPath: string,
  store: RuntimeStore
): Promise<string> {
  try {
    return await resolveRuntimeAuthorizedPath(targetPath, store)
  } catch (containedError) {
    if (!isPathOutsideAllowedDirectoriesError(containedError)) {
      throw containedError
    }
    try {
      const resolved = await resolveProjectFolderLinkPath(targetPath, (path) =>
        resolveAuthorizedPath(path, store)
      )
      assertWslBridgePathOnline(resolved)
      if (
        isDeviceNamespacePath(resolved) ||
        isWindowsReservedDeviceName(resolved) ||
        isNetworkSharePath(resolved)
      ) {
        throw containedError
      }
      return resolved
    } catch (linkError) {
      throw isPathOutsideAllowedDirectoriesError(linkError) ? containedError : linkError
    }
  }
}
