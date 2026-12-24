import type { EditorGet, EditorSet } from '../types/editor-set-get'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import type { TreeNode } from '@/components/right-sidebar/file-explorer/tree/file-explorer-types'

export type PendingExplorerReveal = {
  worktreeId: string
  filePath: string
  requestId: number
  flash?: boolean
  inlineAction?: {
    owner: string
    run: (row: TreeNode) => void
  }
}

/** A linked folder outside its workspace, listed in the Files panel until the next sidebar route. */
export type LinkedExplorerFolder = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  folderPath: string
  /** The folder the link named; Back climbs to it, then leaves the list. */
  linkedRoot: string
}

export type ExplorerDirState = {
  linkedExplorerFolder:
    | (LinkedExplorerFolder & { shownInWorktreeId: string | null; routeRequestId: number })
    | null
  showLinkedFolderInExplorer: (folder: LinkedExplorerFolder) => void
  expandedDirs: Record<string, Set<string>>
  collapseAllDirs: (worktreeId: string) => void
  collapseDirSubtree: (worktreeId: string, dirPath: string) => void
  toggleDir: (worktreeId: string, dirPath: string) => void
  pendingExplorerReveal: PendingExplorerReveal | null
  revealInExplorer: (
    worktreeId: string,
    filePath: string,
    inlineAction?: PendingExplorerReveal['inlineAction']
  ) => void
  clearPendingExplorerReveal: (expected?: PendingExplorerReveal) => void
}

export function createExplorerDirState(set: EditorSet, _get: EditorGet): ExplorerDirState {
  return {
    expandedDirs: {},
    linkedExplorerFolder: null,
    showLinkedFolderInExplorer: (folder) =>
      set((s) => {
        const routeRequestId = s.rightSidebarRouteRequestId + 1
        return {
          rightSidebarOpen: true,
          rightSidebarTab: 'explorer',
          rightSidebarExplorerView: 'files',
          rightSidebarRouteRequestId: routeRequestId,
          rightSidebarRouteWorktreeId: null,
          linkedExplorerFolder: {
            ...folder,
            shownInWorktreeId: s.activeWorktreeId,
            routeRequestId
          }
        }
      }),
    collapseAllDirs: (worktreeId) =>
      set((s) => {
        const current = s.expandedDirs[worktreeId]
        if (!current?.size) {
          return s
        }
        return {
          expandedDirs: {
            ...s.expandedDirs,
            [worktreeId]: new Set<string>()
          }
        }
      }),
    collapseDirSubtree: (worktreeId, dirPath) =>
      set((s) => {
        const current = s.expandedDirs[worktreeId]
        if (!current?.size) {
          return s
        }
        const next = new Set(
          Array.from(current).filter((expandedDir) => !isPathInsideOrEqual(dirPath, expandedDir))
        )
        if (next.size === current.size) {
          return s
        }
        return { expandedDirs: { ...s.expandedDirs, [worktreeId]: next } }
      }),
    toggleDir: (worktreeId, dirPath) =>
      set((s) => {
        const current = s.expandedDirs[worktreeId] ?? new Set<string>()
        const next = new Set(current)
        if (next.has(dirPath)) {
          next.delete(dirPath)
        } else {
          next.add(dirPath)
        }
        return { expandedDirs: { ...s.expandedDirs, [worktreeId]: next } }
      }),
    pendingExplorerReveal: null,
    revealInExplorer: (worktreeId, filePath, inlineAction) =>
      set((s) => ({
        rightSidebarOpen: true,
        rightSidebarTab: 'explorer',
        rightSidebarExplorerView: 'files',
        rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
        rightSidebarRouteWorktreeId: worktreeId,
        rightSidebarExplorerViewByWorktree: {
          ...s.rightSidebarExplorerViewByWorktree,
          [worktreeId]: 'files'
        },
        pendingExplorerReveal: {
          worktreeId,
          filePath,
          requestId: Date.now(),
          ...(inlineAction ? { inlineAction } : {})
        }
      })),
    clearPendingExplorerReveal: (expected) =>
      set((state) =>
        expected && state.pendingExplorerReveal !== expected
          ? state
          : { pendingExplorerReveal: null }
      )
  }
}
