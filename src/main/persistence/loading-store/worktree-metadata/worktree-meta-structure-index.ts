import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'

const trackedRecords = new WeakSet<Record<string, WorktreeMeta>>()
const cacheByMeta = new WeakMap<Record<string, WorktreeMeta>, Map<string, string[]>>()

export function trackIndexedWorktreeMetaRecord(worktreeMeta: Record<string, WorktreeMeta>): void {
  trackedRecords.add(worktreeMeta)
}

export function invalidateWorktreeMetaStructureIndex(
  worktreeMeta: Record<string, WorktreeMeta>
): void {
  trackedRecords.add(worktreeMeta)
  cacheByMeta.delete(worktreeMeta)
}

function getFolderInstancesByRoot(
  worktreeMeta: Record<string, WorktreeMeta>
): Map<string, string[]> {
  const cached = cacheByMeta.get(worktreeMeta)
  if (cached) {
    return cached
  }
  const byRootId = new Map<string, string[]>()
  for (const worktreeId in worktreeMeta) {
    if (!Object.hasOwn(worktreeMeta, worktreeId)) {
      continue
    }
    // Index every separator occurrence so folder roots containing `::workspace:` keep their instances.
    let idx = worktreeId.indexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
    while (idx !== -1) {
      if (idx > 0) {
        const rootId = worktreeId.slice(0, idx)
        const ids = byRootId.get(rootId)
        if (ids) {
          ids.push(worktreeId)
        } else {
          byRootId.set(rootId, [worktreeId])
        }
      }
      idx = worktreeId.indexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR, idx + 1)
    }
  }
  cacheByMeta.set(worktreeMeta, byRootId)
  return byRootId
}

/** Returns indexed folder instance IDs for Store-tracked metadata records, or null for untracked mocks. */
export function getIndexedFolderWorkspaceInstanceIds(
  worktreeMeta: Record<string, WorktreeMeta>,
  rootId: string
): readonly string[] | null {
  return trackedRecords.has(worktreeMeta)
    ? (getFolderInstancesByRoot(worktreeMeta).get(rootId) ?? [])
    : null
}
