import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { resolveAuthorizedPath, type ResolveAuthorizedPathOptions } from './filesystem-auth'
import { getFloatingWorkspaceFileRootsWithAsyncHome } from '../../worktrees/floating-workspace-directory'

/**
 * resolveDesktopAuthorizedPath (local-file-access-resolution.ts) with the same roots, for IPC
 * handlers: the floating-workspace home is realpathed asynchronously, not with realpathSync.
 */
export async function resolveDesktopAuthorizedPathWithAsyncHome(
  targetPath: string,
  store: RuntimeStore,
  options: ResolveAuthorizedPathOptions = {}
): Promise<string> {
  return resolveAuthorizedPath(targetPath, store, {
    ...options,
    ...(await getFloatingWorkspaceFileRootsWithAsyncHome(store))
  })
}
