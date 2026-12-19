import {
  normalizeRuntimePathForComparison,
  rebasePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId
} from '../../../shared/workspace-session/workspace-session-pane-ownership'
import type { Tab, TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'

function rebaseOpenFiles(
  files: readonly PersistedOpenFile[],
  oldRoot: string,
  newRoot: string
): { files: PersistedOpenFile[]; pathMap: Map<string, string> } | null {
  const proposed = files.map((file) => {
    const nextPath = rebasePathInsideRoot(file.filePath, oldRoot, newRoot)
    return nextPath && nextPath !== file.filePath ? nextPath : null
  })
  const candidates = new Map<string, number>()
  const blocked: string[] = []
  for (const [index, file] of files.entries()) {
    const nextPath = proposed[index]
    const key = nextPath ? normalizeRuntimePathForComparison(nextPath) : null
    if (key === null || candidates.has(key)) {
      proposed[index] = null
      blocked.push(normalizeRuntimePathForComparison(file.filePath))
    } else {
      candidates.set(key, index)
    }
  }
  // A rejected move retains its source; propagate that collision before writing any row.
  for (const retainedSource of blocked) {
    const index = candidates.get(retainedSource)
    if (index !== undefined) {
      candidates.delete(retainedSource)
      proposed[index] = null
      blocked.push(normalizeRuntimePathForComparison(files[index]!.filePath))
    }
  }
  const pathMap = new Map<string, string>()
  const nextFiles = files.map((file, index) => {
    const nextPath = proposed[index]
    if (!nextPath) {
      return file
    }
    pathMap.set(file.filePath, nextPath)
    return { ...file, filePath: nextPath }
  })
  return pathMap.size ? { files: nextFiles, pathMap } : null
}

type WorktreeMove = { from: string; to: string }

function remapEditorId(
  id: string,
  pathMap: ReadonlyMap<string, string> | undefined,
  worktree: WorktreeMove
): string {
  const owned = parseOwnedEditorFileId(id)
  if (owned) {
    if (owned.worktreeId !== worktree.from && owned.worktreeId !== worktree.to) {
      return id
    }
    return ownedEditorFileId(
      pathMap?.get(owned.filePath) ?? owned.filePath,
      worktree.to,
      owned.runtimeKey
    )
  }
  if (!pathMap) {
    return id
  }
  const direct = pathMap.get(id)
  if (direct) {
    return direct
  }
  for (const [oldPath, newPath] of pathMap) {
    if (id.endsWith(`::${oldPath}`)) {
      return `${id.slice(0, id.length - oldPath.length)}${newPath}`
    }
  }
  return id
}

function rebaseUnifiedTabsAndGroups(
  session: WorkspaceSessionState,
  keys: readonly string[],
  pathsByKey: ReadonlyMap<string, ReadonlyMap<string, string>>,
  edit: () => WorkspaceSessionState,
  worktree: WorktreeMove
): void {
  const tabIdsByKey = new Map<string, Map<string, string>>()
  if (session.unifiedTabs) {
    let tabsChanged = false
    const nextUnified: Record<string, Tab[]> = { ...session.unifiedTabs }
    for (const key of keys) {
      const list = session.unifiedTabs[key]
      if (!list) {
        continue
      }
      let bucketChanged = false
      const paths = pathsByKey.get(key)
      const tabIdMap = new Map<string, string>()
      const nextList = list.map((tab) => {
        if (tab.contentType !== 'editor') {
          return tab
        }
        const nextId = remapEditorId(tab.id, paths, worktree)
        const nextEntityId = remapEditorId(tab.entityId, paths, worktree)
        if (nextId === tab.id && nextEntityId === tab.entityId) {
          return tab
        }
        if (nextId !== tab.id) {
          tabIdMap.set(tab.id, nextId)
        }
        bucketChanged = true
        return { ...tab, id: nextId, entityId: nextEntityId }
      })
      if (tabIdMap.size > 0) {
        tabIdsByKey.set(key, tabIdMap)
      }
      if (bucketChanged) {
        nextUnified[key] = nextList
        tabsChanged = true
      }
    }
    if (tabsChanged) {
      edit().unifiedTabs = nextUnified
    }
  }
  if (tabIdsByKey.size > 0 && session.tabGroups) {
    let groupsChanged = false
    const nextGroups: Record<string, TabGroup[]> = { ...session.tabGroups }
    for (const key of keys) {
      const groups = session.tabGroups[key]
      const tabIdMap = tabIdsByKey.get(key)
      if (!groups || !tabIdMap) {
        continue
      }
      let bucketChanged = false
      const nextList = groups.map((group) => {
        const activeTabId = group.activeTabId
          ? (tabIdMap.get(group.activeTabId) ?? group.activeTabId)
          : group.activeTabId
        const tabOrder = group.tabOrder.map((id) => tabIdMap.get(id) ?? id)
        const recentTabIds = group.recentTabIds?.map((id) => tabIdMap.get(id) ?? id)
        const orderChanged = tabOrder.some((id, i) => id !== group.tabOrder[i])
        const recentChanged =
          recentTabIds !== undefined &&
          group.recentTabIds !== undefined &&
          recentTabIds.some((id, i) => id !== group.recentTabIds![i])
        if (activeTabId === group.activeTabId && !orderChanged && !recentChanged) {
          return group
        }
        bucketChanged = true
        return {
          ...group,
          activeTabId,
          tabOrder,
          ...(recentTabIds !== undefined ? { recentTabIds } : {})
        }
      })
      if (bucketChanged) {
        nextGroups[key] = nextList
        groupsChanged = true
      }
    }
    if (groupsChanged) {
      edit().tabGroups = nextGroups
    }
  }
}

export function rebaseOpenFileSessionPaths(
  session: WorkspaceSessionState,
  keys: readonly string[],
  oldRoot: string,
  newRoot: string,
  edit: () => WorkspaceSessionState,
  worktree: WorktreeMove
): void {
  const pathsByKey = new Map<string, ReadonlyMap<string, string>>()
  const allMovedFiles = new Map<string, string>()
  if (session.openFilesByWorktree) {
    let filesChanged = false
    const nextOpenFiles = { ...session.openFilesByWorktree }
    for (const key of keys) {
      const list = session.openFilesByWorktree[key]
      if (!list) {
        continue
      }
      const rebased = rebaseOpenFiles(list, oldRoot, newRoot)
      if (rebased) {
        pathsByKey.set(key, rebased.pathMap)
        nextOpenFiles[key] = rebased.files
        filesChanged = true
        for (const [fromPath, toPath] of rebased.pathMap) {
          allMovedFiles.set(fromPath, toPath)
        }
      }
    }
    if (filesChanged) {
      edit().openFilesByWorktree = nextOpenFiles
    }
  }
  if (session.activeFileIdByWorktree) {
    let activeChanged = false
    const nextActive = { ...session.activeFileIdByWorktree }
    for (const key of keys) {
      const activeId = session.activeFileIdByWorktree[key]
      if (activeId) {
        const remapped = remapEditorId(activeId, pathsByKey.get(key), worktree)
        if (remapped !== activeId) {
          nextActive[key] = remapped
          activeChanged = true
        }
      }
    }
    if (activeChanged) {
      edit().activeFileIdByWorktree = nextActive
    }
  }
  if (session.markdownFrontmatterVisible) {
    let fmChanged = false
    const nextFm = { ...session.markdownFrontmatterVisible }
    for (const [fromPath, toPath] of allMovedFiles) {
      if (fromPath in nextFm && !(toPath in nextFm)) {
        nextFm[toPath] = nextFm[fromPath]!
        delete nextFm[fromPath]
        fmChanged = true
      }
    }
    if (fmChanged) {
      edit().markdownFrontmatterVisible = nextFm
    }
  }
  rebaseUnifiedTabsAndGroups(session, keys, pathsByKey, edit, worktree)
}
