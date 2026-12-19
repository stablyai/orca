import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserWorkspace } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import { rebaseFileUriInsideRoot, rebaseWorktreeMetaPaths } from './worktree-meta-path-rebase'
import { rebaseOpenFileSessionPaths } from './worktree-open-file-path-rebase'

export { rebaseFileUriInsideRoot, rebaseWorktreeMetaPaths }

function rebaseTerminalTabs(
  tabs: readonly TerminalTab[],
  oldRoot: string,
  newRoot: string
): TerminalTab[] | null {
  let changed = false
  const next = tabs.map((tab) => {
    if (!tab.startupCwd) {
      return tab
    }
    const rebased = rebasePathInsideRoot(tab.startupCwd, oldRoot, newRoot)
    if (!rebased || rebased === tab.startupCwd) {
      return tab
    }
    changed = true
    return { ...tab, startupCwd: rebased }
  })
  return changed ? next : null
}

/** Rebases saved paths inside `oldRoot` to `newRoot` for a relocated worktree's session records. */
export function rebaseWorkspaceSessionPathsForWorktree(
  session: WorkspaceSessionState,
  worktreeId: string,
  oldRoot: string,
  newRoot: string,
  oldWorktreeId: string
): WorkspaceSessionState | null {
  const keys = [worktreeId, worktreeWorkspaceKey(worktreeId)]
  let next: WorkspaceSessionState | null = null
  const edit = (): WorkspaceSessionState => (next ??= { ...session })

  if (session.tabsByWorktree) {
    let tabsChanged = false
    const nextTabs = { ...session.tabsByWorktree }
    for (const key of keys) {
      const list = session.tabsByWorktree[key]
      if (!list) {
        continue
      }
      const rebased = rebaseTerminalTabs(list, oldRoot, newRoot)
      if (rebased) {
        nextTabs[key] = rebased
        tabsChanged = true
      }
    }
    if (tabsChanged) {
      edit().tabsByWorktree = nextTabs
    }
  }

  rebaseOpenFileSessionPaths(session, keys, oldRoot, newRoot, edit, {
    from: oldWorktreeId,
    to: worktreeId
  })

  if (session.browserTabsByWorktree) {
    let browserTabsChanged = false
    const nextBrowserTabs: Record<string, BrowserWorkspace[]> = { ...session.browserTabsByWorktree }
    for (const key of keys) {
      const list = session.browserTabsByWorktree[key]
      if (!list) {
        continue
      }
      let bucketChanged = false
      const nextList = list.map((workspace) => {
        const rebased = rebaseFileUriInsideRoot(workspace.url, oldRoot, newRoot)
        if (!rebased) {
          return workspace
        }
        bucketChanged = true
        return { ...workspace, url: rebased }
      })
      if (bucketChanged) {
        nextBrowserTabs[key] = nextList
        browserTabsChanged = true
      }
    }
    if (browserTabsChanged) {
      edit().browserTabsByWorktree = nextBrowserTabs
    }
  }

  if (session.browserPagesByWorkspace) {
    let pagesChanged = false
    const nextPages: Record<string, PersistedBrowserPage[]> = {
      ...session.browserPagesByWorkspace
    }
    for (const [workspaceId, pages] of Object.entries(session.browserPagesByWorkspace)) {
      let bucketChanged = false
      const nextList = pages.map((page) => {
        if (page.worktreeId !== worktreeId) {
          return page
        }
        const rebased = rebaseFileUriInsideRoot(page.url, oldRoot, newRoot)
        if (!rebased) {
          return page
        }
        bucketChanged = true
        return { ...page, url: rebased }
      })
      if (bucketChanged) {
        nextPages[workspaceId] = nextList
        pagesChanged = true
      }
    }
    if (pagesChanged) {
      edit().browserPagesByWorkspace = nextPages
    }
  }

  return next
}
