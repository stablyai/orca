import {
  normalizeRuntimePathForComparison,
  rebasePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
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
  // Reserve unchanged paths first so a moving file cannot collide with a file staying in place.
  const occupied = new Set<string>()
  for (let i = 0; i < files.length; i += 1) {
    if (proposed[i] === null) {
      occupied.add(normalizeRuntimePathForComparison(files[i]!.filePath))
    }
  }
  const pathMap = new Map<string, string>()
  let changed = false
  const nextFiles = files.map((file, index) => {
    const nextPath = proposed[index]
    if (!nextPath) {
      return file
    }
    const nextKey = normalizeRuntimePathForComparison(nextPath)
    if (occupied.has(nextKey)) {
      return file
    }
    occupied.add(nextKey)
    pathMap.set(file.filePath, nextPath)
    changed = true
    return { ...file, filePath: nextPath }
  })
  return changed ? { files: nextFiles, pathMap } : null
}

function remapEditorId(id: string, pathMap: ReadonlyMap<string, string>): string {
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
  pathMap: ReadonlyMap<string, string>,
  edit: () => WorkspaceSessionState
): void {
  const tabIdMap = new Map<string, string>()
  if (session.unifiedTabs) {
    let tabsChanged = false
    const nextUnified: Record<string, Tab[]> = { ...session.unifiedTabs }
    for (const key of keys) {
      const list = session.unifiedTabs[key]
      if (!list) {
        continue
      }
      let bucketChanged = false
      const nextList = list.map((tab) => {
        if (tab.contentType !== 'editor') {
          return tab
        }
        const nextId = remapEditorId(tab.id, pathMap)
        const nextEntityId = remapEditorId(tab.entityId, pathMap)
        if (nextId === tab.id && nextEntityId === tab.entityId) {
          return tab
        }
        if (nextId !== tab.id) {
          tabIdMap.set(tab.id, nextId)
        }
        bucketChanged = true
        return { ...tab, id: nextId, entityId: nextEntityId }
      })
      if (bucketChanged) {
        nextUnified[key] = nextList
        tabsChanged = true
      }
    }
    if (tabsChanged) {
      edit().unifiedTabs = nextUnified
    }
  }
  if (tabIdMap.size > 0 && session.tabGroups) {
    let groupsChanged = false
    const nextGroups: Record<string, TabGroup[]> = { ...session.tabGroups }
    for (const key of keys) {
      const groups = session.tabGroups[key]
      if (!groups) {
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
  edit: () => WorkspaceSessionState
): void {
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
  if (allMovedFiles.size === 0) {
    return
  }
  if (session.activeFileIdByWorktree) {
    let activeChanged = false
    const nextActive = { ...session.activeFileIdByWorktree }
    for (const key of keys) {
      const activeId = session.activeFileIdByWorktree[key]
      if (activeId) {
        const remapped = remapEditorId(activeId, allMovedFiles)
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
  rebaseUnifiedTabsAndGroups(session, keys, allMovedFiles, edit)
}
