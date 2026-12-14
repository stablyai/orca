import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import type { BrowserPageDocLocation } from '../../../shared/browser/workspaces/browser-workspace-types'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  rewriteOrcadMigrationPathValue,
  type OrcadMigrationPathRewriter
} from '../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'

export function rebaseIfInside(value: string, oldRoot: string, newRoot: string): string {
  return rebasePathInsideRoot(value, oldRoot, newRoot) ?? value
}

function createRelocationPathRewriter(
  oldRoot: string,
  newRoot: string
): OrcadMigrationPathRewriter {
  return {
    path: (value, form) =>
      form === 'relative' || form === 'url' ? value : rebaseIfInside(value, oldRoot, newRoot)
  }
}

function rebaseDocLocation(
  docLocation: BrowserPageDocLocation,
  worktreeIds: ReadonlyMap<string, string>,
  oldPath: string,
  newPath: string
): BrowserPageDocLocation | null {
  const nextWorktreeId = worktreeIds.get(docLocation.worktreeId) ?? docLocation.worktreeId
  const nextFilePath = rebaseIfInside(docLocation.filePath, oldPath, newPath)
  if (nextWorktreeId === docLocation.worktreeId && nextFilePath === docLocation.filePath) {
    return null
  }
  return { ...docLocation, worktreeId: nextWorktreeId, filePath: nextFilePath }
}

function rewriteTabGroupIds(
  values: string[] | undefined,
  rewriter: OrcadMigrationPathRewriter
): { next: string[] | undefined; changed: boolean } {
  if (!values) {
    return { next: values, changed: false }
  }
  let changed = false
  const next = values.map((id) => {
    const rewritten = rewriteOrcadMigrationPathValue(id, 'editor-file-id', rewriter)
    if (rewritten !== id) {
      changed = true
    }
    return rewritten
  })
  return { next, changed }
}

function rebaseWorktreeScopedSessionKey(
  session: WorkspaceSessionState,
  edit: () => WorkspaceSessionState,
  sessionKey: string,
  newWorktreeId: string,
  worktreeIds: ReadonlyMap<string, string>,
  oldPath: string,
  newPath: string,
  rewriter: OrcadMigrationPathRewriter
): void {
  const tabs = session.tabsByWorktree[sessionKey]
  if (
    tabs?.some(
      (tab) =>
        (tab.startupCwd && rebasePathInsideRoot(tab.startupCwd, oldPath, newPath)) ||
        (tab.ptyId &&
          rewriteOrcadMigrationPathValue(tab.ptyId, 'pty-session-id', rewriter) !== tab.ptyId)
    )
  ) {
    edit().tabsByWorktree = {
      ...edit().tabsByWorktree,
      [sessionKey]: tabs.map((tab) => ({
        ...tab,
        ...(tab.startupCwd ? { startupCwd: rebaseIfInside(tab.startupCwd, oldPath, newPath) } : {}),
        ...(tab.ptyId
          ? { ptyId: rewriteOrcadMigrationPathValue(tab.ptyId, 'pty-session-id', rewriter) }
          : {})
      }))
    }
  }

  const files = session.openFilesByWorktree?.[sessionKey]
  if (
    files?.some(
      (file) =>
        rebasePathInsideRoot(file.filePath, oldPath, newPath) || file.worktreeId !== newWorktreeId
    )
  ) {
    edit().openFilesByWorktree = {
      ...edit().openFilesByWorktree,
      [sessionKey]: files.map((file) => ({
        ...file,
        worktreeId: newWorktreeId,
        filePath: rebaseIfInside(file.filePath, oldPath, newPath)
      }))
    }
  }

  const activeFileId = session.activeFileIdByWorktree?.[sessionKey]
  if (typeof activeFileId === 'string') {
    const nextActiveFileId = rewriteOrcadMigrationPathValue(
      activeFileId,
      'editor-file-id',
      rewriter
    )
    if (nextActiveFileId !== activeFileId) {
      edit().activeFileIdByWorktree = {
        ...edit().activeFileIdByWorktree,
        [sessionKey]: nextActiveFileId
      }
    }
  }

  const unifiedTabs = session.unifiedTabs?.[sessionKey]
  if (unifiedTabs) {
    let unifiedChanged = false
    const nextUnifiedTabs = unifiedTabs.map((tab) => {
      const nextId = rewriteOrcadMigrationPathValue(tab.id, 'editor-file-id', rewriter)
      const nextEntityId = rewriteOrcadMigrationPathValue(tab.entityId, 'editor-file-id', rewriter)
      const nextTabWorktreeId = worktreeIds.get(tab.worktreeId) ?? tab.worktreeId
      if (
        nextId !== tab.id ||
        nextEntityId !== tab.entityId ||
        nextTabWorktreeId !== tab.worktreeId
      ) {
        unifiedChanged = true
        return { ...tab, id: nextId, entityId: nextEntityId, worktreeId: nextTabWorktreeId }
      }
      return tab
    })
    if (unifiedChanged) {
      edit().unifiedTabs = { ...edit().unifiedTabs, [sessionKey]: nextUnifiedTabs }
    }
  }

  const tabGroups = session.tabGroups?.[sessionKey]
  if (tabGroups) {
    let groupsChanged = false
    const nextGroups = tabGroups.map((group) => {
      const nextActive =
        typeof group.activeTabId === 'string'
          ? rewriteOrcadMigrationPathValue(group.activeTabId, 'editor-file-id', rewriter)
          : group.activeTabId
      const order = rewriteTabGroupIds(group.tabOrder, rewriter)
      const recent = rewriteTabGroupIds(group.recentTabIds, rewriter)
      const nextGroupWorktreeId = worktreeIds.get(group.worktreeId) ?? group.worktreeId
      if (
        nextActive !== group.activeTabId ||
        order.changed ||
        recent.changed ||
        nextGroupWorktreeId !== group.worktreeId
      ) {
        groupsChanged = true
        return {
          ...group,
          worktreeId: nextGroupWorktreeId,
          activeTabId: nextActive,
          tabOrder: order.next ?? group.tabOrder,
          ...(recent.next ? { recentTabIds: recent.next } : {})
        }
      }
      return group
    })
    if (groupsChanged) {
      edit().tabGroups = { ...edit().tabGroups, [sessionKey]: nextGroups }
    }
  }

  const browserTabs = session.browserTabsByWorktree?.[sessionKey]
  if (browserTabs) {
    let tabsChanged = false
    const nextBrowserTabs = browserTabs.map((tab) => {
      const nextDoc = tab.docLocation
        ? rebaseDocLocation(tab.docLocation, worktreeIds, oldPath, newPath)
        : null
      const nextTabWorktreeId = worktreeIds.get(tab.worktreeId) ?? tab.worktreeId
      if (nextDoc || nextTabWorktreeId !== tab.worktreeId) {
        tabsChanged = true
        return {
          ...tab,
          worktreeId: nextTabWorktreeId,
          ...(nextDoc ? { docLocation: nextDoc } : {})
        }
      }
      return tab
    })
    if (tabsChanged) {
      edit().browserTabsByWorktree = {
        ...edit().browserTabsByWorktree,
        [sessionKey]: nextBrowserTabs
      }
    }
  }
}

/** Rebases worktree paths and editor/PTY/doc IDs inside a persisted workspace session snapshot. */
export function rebaseRelocatedSessionPaths(
  session: WorkspaceSessionState,
  worktreeIds: ReadonlyMap<string, string>,
  oldPath: string,
  newPath: string
): WorkspaceSessionState {
  let next: WorkspaceSessionState | null = null
  const edit = (): WorkspaceSessionState => (next ??= { ...session })
  const rewriter = createRelocationPathRewriter(oldPath, newPath)

  for (const newWorktreeId of worktreeIds.values()) {
    for (const sessionKey of [newWorktreeId, worktreeWorkspaceKey(newWorktreeId)]) {
      rebaseWorktreeScopedSessionKey(
        session,
        edit,
        sessionKey,
        newWorktreeId,
        worktreeIds,
        oldPath,
        newPath,
        rewriter
      )
    }
  }

  if (session.browserPagesByWorkspace) {
    for (const [workspaceId, browserPages] of Object.entries(session.browserPagesByWorkspace)) {
      let pagesChanged = false
      const nextPages = browserPages.map((page) => {
        const nextDoc = page.docLocation
          ? rebaseDocLocation(page.docLocation, worktreeIds, oldPath, newPath)
          : null
        const nextFrom =
          page.convertedFrom?.kind === 'workspace-doc'
            ? rebaseDocLocation(page.convertedFrom.docLocation, worktreeIds, oldPath, newPath)
            : null
        const nextTo =
          page.convertedTo?.kind === 'workspace-doc'
            ? rebaseDocLocation(page.convertedTo.docLocation, worktreeIds, oldPath, newPath)
            : null
        const nextPageWorktreeId = worktreeIds.get(page.worktreeId) ?? page.worktreeId
        if (nextDoc || nextFrom || nextTo || nextPageWorktreeId !== page.worktreeId) {
          pagesChanged = true
          return {
            ...page,
            worktreeId: nextPageWorktreeId,
            ...(nextDoc ? { docLocation: nextDoc } : {}),
            ...(nextFrom && page.convertedFrom?.kind === 'workspace-doc'
              ? { convertedFrom: { ...page.convertedFrom, docLocation: nextFrom } }
              : {}),
            ...(nextTo && page.convertedTo?.kind === 'workspace-doc'
              ? { convertedTo: { ...page.convertedTo, docLocation: nextTo } }
              : {})
          }
        }
        return page
      })
      if (pagesChanged) {
        edit().browserPagesByWorkspace = {
          ...edit().browserPagesByWorkspace,
          [workspaceId]: nextPages
        }
      }
    }
  }

  if (session.markdownFrontmatterVisible) {
    let frontmatterChanged = false
    const nextFrontmatter: Record<string, boolean> = {}
    for (const [key, visible] of Object.entries(session.markdownFrontmatterVisible)) {
      const nextKey = rewriteOrcadMigrationPathValue(key, 'editor-file-id', rewriter)
      if (nextKey !== key) {
        frontmatterChanged = true
      }
      nextFrontmatter[nextKey] = visible
    }
    if (frontmatterChanged) {
      edit().markdownFrontmatterVisible = nextFrontmatter
    }
  }

  return next ?? session
}
