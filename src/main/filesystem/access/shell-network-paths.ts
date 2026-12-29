import { resolve } from 'node:path'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { extractUncShareHost } from '#shared/file-access/unc-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isDeviceNamespacePath, isNetworkSharePath } from './automatic-load-path-text'
import { getAllowedRoots } from './filesystem-allowed-roots'
import { isApprovedUncHost } from './unc-host-approval'

export async function permitStoreShellNetworkPaths(
  store: RuntimeStore,
  paths: readonly string[]
): Promise<boolean[]> {
  const allowedUncHosts = store.getSettings().allowedUncHosts
  let roots: readonly string[] | undefined
  const results: boolean[] = []
  for (const filePath of paths) {
    if (isDeviceNamespacePath(filePath)) {
      results.push(false)
      continue
    }
    if (!isNetworkSharePath(filePath)) {
      results.push(true)
      continue
    }
    const host = extractUncShareHost(filePath)
    if (host && isApprovedUncHost(host, allowedUncHosts)) {
      results.push(true)
      continue
    }
    roots ??= await getAllowedRoots(store)
    const resolvedTarget = resolve(filePath)
    results.push(roots.some((root) => isPathInsideOrEqual(root, resolvedTarget)))
  }
  return results
}
