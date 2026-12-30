import {
  createNormalizedPathInsideOrEqualMatcher,
  isPosixAbsolutePath,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

// Tree rows share the listing's spelling; POSIX siblings can differ only in Unicode form.
export function createListedDeletionPathMatcher(root: string) {
  if (isPosixAbsolutePath(root)) {
    const prefix = `${root.replace(/\/+$/, '')}/`
    return (candidate: string, _normalized?: string) =>
      candidate === root || candidate.startsWith(prefix)
  }
  const matches = createNormalizedPathInsideOrEqualMatcher(root)
  return (candidate: string, normalized = normalizeRuntimePathForComparison(candidate)) =>
    matches(normalized)
}

// Delete selected ancestors only; separate descendant requests would race missing paths and report spurious errors.
export function selectDeletionRoots(nodes: TreeNode[]): TreeNode[] {
  const directories = nodes
    .filter((node) => node.isDirectory)
    .map((node) => ({ node, matches: createListedDeletionPathMatcher(node.path) }))
  if (directories.length === 0) {
    return [...nodes]
  }
  return nodes.filter((node) => {
    const candidate = normalizeRuntimePathForComparison(node.path)
    return !directories.some((other) => other.node !== node && other.matches(node.path, candidate))
  })
}

export function remainingDeletionSelection(
  nodes: TreeNode[],
  deletedRoots: TreeNode[]
): Set<string> {
  const matchers = deletedRoots.map((node) => createListedDeletionPathMatcher(node.path))
  return new Set(
    nodes.filter((node) => !matchers.some((matches) => matches(node.path))).map((node) => node.path)
  )
}

type RunBatchDeletionParams = {
  roots: TreeNode[]
  needsConfirmation: boolean
  confirmBatch: () => Promise<boolean>
  deleteNode: (node: TreeNode) => Promise<boolean>
}

// Confirm once for the whole selection; return deleted roots or null on cancellation.
export async function runBatchDeletion({
  roots,
  needsConfirmation,
  confirmBatch,
  deleteNode
}: RunBatchDeletionParams): Promise<TreeNode[] | null> {
  if (needsConfirmation && !(await confirmBatch())) {
    return null
  }
  // Delete sequentially in tree order to avoid concurrent parent-directory writes and nondeterministic failure toasts.
  const deleted: TreeNode[] = []
  for (const node of roots) {
    if (await deleteNode(node)) {
      deleted.push(node)
    }
  }
  return deleted
}
