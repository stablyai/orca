import { dirname, resolve } from 'node:path'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { measureReclaimableBytesViaWorker } from '../space-analysis/workspace-space-scan-worker-client'
import type { DecidedCleanupWorkspace } from './workspace-cleanup-enabled-rules'

export async function measureRemovalSizes(
  removals: readonly DecidedCleanupWorkspace[],
  signal: AbortSignal
): Promise<void> {
  if (removals.length === 0) {
    return
  }
  const targets = removals.map(({ ref }) => ({
    path: resolve(ref.path),
    excludePaths: new Array<string>()
  }))
  const byPath = new Map(targets.map((target) => [canonicalWorktreePath(target.path), target]))
  for (const { path } of targets) {
    // The closest candidate ancestor skips the whole subtree, including deeper candidates.
    for (
      let child = path, parent = dirname(path);
      parent !== child;
      child = parent, parent = dirname(parent)
    ) {
      const ancestor = byPath.get(canonicalWorktreePath(parent))
      if (ancestor) {
        ancestor.excludePaths.push(path)
        break
      }
    }
  }
  const sizes = await measureReclaimableBytesViaWorker(targets, { budgetMs: 10_000, signal })
  removals.forEach(({ ref }, index) => {
    const bytes = sizes?.[index]
    if (bytes == null) {
      delete ref.sizeBytes
    } else {
      ref.sizeBytes = bytes
    }
  })
}
