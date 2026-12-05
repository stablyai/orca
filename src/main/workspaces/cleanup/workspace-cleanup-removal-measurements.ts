import { dirname, isAbsolute, resolve } from 'node:path'
import { measureWorkspaceReclaimableSizeViaWorker } from '../space-analysis/workspace-space-scan-worker-client'
import type { CleanupRemovalTarget } from './workspace-cleanup-removal-step'

const MEASUREMENT_BUDGET_MS = 10_000

function measurementPathKey(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function nestedParents(
  removals: readonly CleanupRemovalTarget<unknown>[],
  start: number,
  end: number
): Set<string> {
  const paths = new Set<string>()
  for (let i = start; i <= end; i++) {
    const { path } = removals[i].workspace.ref
    if (isAbsolute(path)) {
      paths.add(measurementPathKey(path))
    }
  }
  const parents = new Set<string>()
  for (const path of paths) {
    let parent = dirname(path)
    while (parent !== dirname(parent)) {
      if (paths.has(parent)) {
        parents.add(parent)
      }
      parent = dirname(parent)
    }
  }
  return parents
}

export function createCleanupRemovalMeasurements(
  removals: readonly CleanupRemovalTarget<unknown>[],
  lastIndexByFolder: ReadonlyMap<string, number>,
  signal?: AbortSignal
): (index: number) => Promise<number | undefined> {
  let measuredThrough = -1
  let budgetMs = MEASUREMENT_BUDGET_MS
  const sizes = new Map<number, number>()
  return async (index) => {
    if (index > measuredThrough && budgetMs > 0 && !signal?.aborted) {
      // Finish interleaving probes before the first cached folder recheck.
      let end = index
      for (let i = index; i <= end; i++) {
        const { localFolderKey } = removals[i].workspace
        if (localFolderKey) {
          end = Math.max(end, lastIndexByFolder.get(localFolderKey) ?? i)
        }
      }
      const parents = end === index ? undefined : nestedParents(removals, index, end)
      for (let i = index; i <= end && budgetMs > 0 && !signal?.aborted; i++) {
        const { path } = removals[i].workspace.ref
        // Skip parents still containing another measured checkout to avoid duplicate bytes.
        if (parents?.has(measurementPathKey(path))) {
          continue
        }
        const startedAt = performance.now()
        const sizeBytes = await measureWorkspaceReclaimableSizeViaWorker(
          path,
          Math.ceil(budgetMs),
          signal
        )
        budgetMs -= performance.now() - startedAt
        if (sizeBytes !== undefined) {
          sizes.set(i, sizeBytes)
        }
      }
      measuredThrough = end
    }
    const sizeBytes = sizes.get(index)
    sizes.delete(index)
    return sizeBytes
  }
}
