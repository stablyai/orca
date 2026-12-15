import type { EditorGet, EditorSet } from '../types/editor-set-get'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import type {
  FileExplorerInstance,
  TreeNode
} from '@/components/right-sidebar/file-explorer/tree/file-explorer-types'

export type PendingExplorerReveal = {
  worktreeId: string
  filePath: string
  requestId: number
  /** Which explorer instance the reveal is for; absent means the sidebar. */
  target?: FileExplorerInstance
  flash?: boolean
  inlineAction?: {
    owner: string
    run: (row: TreeNode) => void
  }
}

export type ExplorerDirState = {
  expandedDirs: Record<string, Set<string>>
  collapseAllDirs: (worktreeId: string) => void
  collapseDirSubtree: (worktreeId: string, dirPath: string) => void
  toggleDir: (worktreeId: string, dirPath: string) => void
  pendingExplorerReveal: PendingExplorerReveal | null
  revealInExplorer: (
    worktreeId: string,
    filePath: string,
    inlineAction?: PendingExplorerReveal['inlineAction'],
    target?: FileExplorerInstance
  ) => void
  clearPendingExplorerReveal: (expected?: PendingExplorerReveal) => void
}

export function createExplorerDirState(set: EditorSet, _get: EditorGet): ExplorerDirState {
  return {
    expandedDirs: {},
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
    revealInExplorer: (worktreeId, filePath, inlineAction, target = 'sidebar') =>
      set((s) => ({
        // A floating reveal must not route/open the sidebar; only its own pane reacts.
        ...(target === 'sidebar'
          ? {
              rightSidebarOpen: true,
              rightSidebarTab: 'explorer' as const,
              rightSidebarExplorerView: 'files' as const,
              rightSidebarRouteRequestId: s.rightSidebarRouteRequestId + 1,
              rightSidebarExplorerViewByWorktree: {
                ...s.rightSidebarExplorerViewByWorktree,
                [worktreeId]: 'files' as const
              }
            }
          : {}),
        pendingExplorerReveal: {
          worktreeId,
          filePath,
          requestId: Date.now(),
          target,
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
