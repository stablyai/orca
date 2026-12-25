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
import { assertOutsideChatCaptures, resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'

export type ProjectAncestorAuthCache = Map<string, Promise<string | undefined>>

/**
 * Authorizes a runtime read: tries normal workspace authorization first, then falls back to a
 * symlink whose own link sits inside a registered project/folder root (matching desktop's
 * project-folder-link rule). Excludes floating workspace, chat scratch, device paths, and shares.
 */
export async function resolveRuntimeReadAuthorizedPath(
  targetPath: string,
  store: RuntimeStore,
  ancestorAuthCache?: ProjectAncestorAuthCache
): Promise<string> {
  try {
    return await resolveRuntimeAuthorizedPath(targetPath, store)
  } catch (containedError) {
    if (!isPathOutsideAllowedDirectoriesError(containedError)) {
      throw containedError
    }
    const authorizeProjectAncestor = async (path: string): Promise<string> => {
      if (!ancestorAuthCache) {
        return resolveAuthorizedPath(path, store)
      }
      let pending = ancestorAuthCache.get(path)
      if (!pending) {
        pending = resolveAuthorizedPath(path, store).catch(() => undefined)
        ancestorAuthCache.set(path, pending)
      }
      const authorized = await pending
      if (authorized === undefined) {
        throw containedError
      }
      return authorized
    }
    try {
      const resolved = await resolveProjectFolderLinkPath(targetPath, authorizeProjectAncestor)
      assertWslBridgePathOnline(resolved)
      if (
        isDeviceNamespacePath(resolved) ||
        isWindowsReservedDeviceName(resolved) ||
        isNetworkSharePath(resolved)
      ) {
        throw containedError
      }
      await assertOutsideChatCaptures(resolved)
      return resolved
    } catch (linkError) {
      throw isPathOutsideAllowedDirectoriesError(linkError) ? containedError : linkError
    }
  }
}
