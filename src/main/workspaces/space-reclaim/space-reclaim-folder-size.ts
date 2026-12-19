import { platform } from 'node:process'
import { basename } from 'node:path'
import { readLocalDuDepthOne } from '../space-analysis/workspace-space-analysis'
import { parseDuOutput, scanLocalEntry } from '../space-analysis/workspace-space-local-scan'
import { WorkspaceSpaceScanCancelledError } from '../space-analysis/workspace-space-scan-control'

/** Sizes of a folder and its direct children, through the same du/Node walk the Space scan uses. */
export async function measureLocalFolderTree(
  path: string,
  signal?: AbortSignal
): Promise<Map<string, number> | null> {
  if (platform !== 'win32') {
    try {
      return parseDuOutput(await readLocalDuDepthOne(path, signal))
    } catch (error) {
      if (error instanceof WorkspaceSpaceScanCancelledError) {
        throw error
      }
    }
  }
  try {
    // Logical bytes, as the Space scan's own Node walk counts them.
    const scan = await scanLocalEntry(path, basename(path), (stats) => stats.size, signal)
    const sizes = new Map<string, number>([[path, scan.sizeBytes]])
    for (const child of scan.children ?? []) {
      sizes.set(child.path, child.sizeBytes)
    }
    return sizes
  } catch (error) {
    if (error instanceof WorkspaceSpaceScanCancelledError) {
      throw error
    }
    return null
  }
}

export async function measureLocalFolderBytes(
  path: string,
  signal?: AbortSignal
): Promise<number | null> {
  const sizes = await measureLocalFolderTree(path, signal)
  if (!sizes) {
    return null
  }
  return sizes.get(path) ?? sizes.get(path.replace(/[\\/]+$/, '')) ?? null
}
