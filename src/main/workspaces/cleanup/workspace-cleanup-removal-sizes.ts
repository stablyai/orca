import { dirname, resolve } from 'node:path'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { measureReclaimableBytesViaWorker } from '../space-analysis/workspace-space-scan-worker-client'

export async function measureRemovalSizes(
  removals: readonly { ref: { path: string; sizeBytes?: number } }[],
  signal: AbortSignal
): Promise<void> {
  if (removals.length === 0) {
    return
  }
  const deadline = performance.now() + 10_000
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
  for (const [index, { ref }] of removals.entries()) {
    const budgetMs = deadline - performance.now()
    const bytes =
      budgetMs > 0 && !signal.aborted
        ? await measureReclaimableBytesViaWorker(targets[index], budgetMs, signal)
        : null
    if (bytes == null) {
      delete ref.sizeBytes
    } else {
      ref.sizeBytes = bytes
    }
  }
}
