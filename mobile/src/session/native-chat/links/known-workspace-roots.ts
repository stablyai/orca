import { normalizeRuntimePathForComparison } from '../../../../../src/shared/file-access/cross-platform-path'

export const EMPTY_WORKSPACE_ROOTS: ReadonlySet<string> = new Set()

export type KnownWorkspaceRoot = {
  path?: unknown
  hostId?: string | null
}

/** Normalized comparison keys for registered workspace roots on the same execution host. */
export function collectKnownWorkspaceRoots(
  worktrees: readonly KnownWorkspaceRoot[] | undefined,
  worktreeHostId: string | null = null
): ReadonlySet<string> {
  const expectedHostId = worktreeHostId ?? 'local'
  const roots = new Set<string>()
  for (const row of worktrees ?? []) {
    if (
      typeof row.path !== 'string' ||
      !row.path.trim() ||
      (row.hostId ?? 'local') !== expectedHostId
    ) {
      continue
    }
    roots.add(normalizeRuntimePathForComparison(row.path))
  }
  return roots
}

export function sameWorkspaceRootSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
): boolean {
  if (left === right) {
    return true
  }
  if (left.size !== right.size) {
    return false
  }
  for (const value of left) {
    if (!right.has(value)) {
      return false
    }
  }
  return true
}
