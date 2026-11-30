import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'

type FolderInstanceCache = {
  revision: number
  byRootId: Map<string, string[]>
}

let structureRevision = 0
const trackedRecords = new WeakSet<Record<string, WorktreeMeta>>()
const cacheByMeta = new WeakMap<Record<string, WorktreeMeta>, FolderInstanceCache>()

/** Register a Store-managed `state.worktreeMeta` object so folder lookups can use the index safely. */
export function trackIndexedWorktreeMetaRecord(worktreeMeta: Record<string, WorktreeMeta>): void {
  trackedRecords.add(worktreeMeta)
}

/** Call after adding or deleting keys on `state.worktreeMeta`. */
export function invalidateWorktreeMetaStructureIndex(): void {
  structureRevision += 1
}

function getFolderInstancesByRoot(
  worktreeMeta: Record<string, WorktreeMeta>
): Map<string, string[]> {
  const cached = cacheByMeta.get(worktreeMeta)
  if (cached && cached.revision === structureRevision) {
    return cached.byRootId
  }
  const byRootId = new Map<string, string[]>()
  for (const worktreeId in worktreeMeta) {
    if (!Object.hasOwn(worktreeMeta, worktreeId)) {
      continue
    }
    const separatorIndex = worktreeId.indexOf(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
    if (separatorIndex <= 0) {
      continue
    }
    const rootId = worktreeId.slice(0, separatorIndex)
    const ids = byRootId.get(rootId)
    if (ids) {
      ids.push(worktreeId)
    } else {
      byRootId.set(rootId, [worktreeId])
    }
  }
  cacheByMeta.set(worktreeMeta, { revision: structureRevision, byRootId })
  return byRootId
}

/** Returns indexed folder instance IDs for Store-tracked metadata records, or null for untracked mocks. */
export function getIndexedFolderWorkspaceInstanceIds(
  worktreeMeta: Record<string, WorktreeMeta>,
  rootId: string
): readonly string[] | null {
  if (!trackedRecords.has(worktreeMeta)) {
    return null
  }
  return getFolderInstancesByRoot(worktreeMeta).get(rootId) ?? []
}
