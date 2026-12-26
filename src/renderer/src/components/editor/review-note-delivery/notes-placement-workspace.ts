import { createContext, useContext, useMemo } from 'react'
import { canLaunchSourceControlSectionAgentInPlace } from '@/components/right-sidebar/source-control/ai/section-agent-placement'
import {
  getLocalWslDropTarget,
  toLocalWslDropPath
} from '@/components/terminal-pane/input/file-drop/terminal-drop-local-wsl'
import { joinHostRelativeFilePath } from '@/lib/path'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store/index'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '@/store/types'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'

/** The tab showing the editor; a folder workspace's tabs show its attached repos' files. */
export const NotesViewTabContext = createContext<string | null | undefined>(undefined)

type NotesPlacement = {
  workspaceId: string
  toAgentNote: <T extends { filePath: string }>(note: T) => T
}

/** The other workspace showing these notes; null when there is none or it is on another host. */
function resolveNotesPlacement(
  state: AppState,
  worktreeId: string,
  viewTabId: string | null | undefined
): NotesPlacement | null {
  const placementWorkspaceId =
    viewTabId && editorTabWorkspace(state.unifiedTabsByWorktree, viewTabId)
  if (!placementWorkspaceId || placementWorkspaceId === worktreeId) {
    return null
  }
  const repoPath = selectKnownWorktreeById(state, worktreeId)?.path
  const workspacePath = selectKnownWorktreeById(state, placementWorkspaceId)?.path
  if (
    !repoPath ||
    !workspacePath ||
    !canLaunchSourceControlSectionAgentInPlace(state, worktreeId, placementWorkspaceId)
  ) {
    return null
  }
  const wslTarget = getLocalWslDropTarget(state, placementWorkspaceId, workspacePath)
  return {
    workspaceId: placementWorkspaceId,
    // Absolute, because agents listed here can run in the folder or in one of its repos.
    toAgentNote: (note) => {
      const path = joinHostRelativeFilePath(repoPath, note.filePath)
      return { ...note, filePath: wslTarget ? toLocalWslDropPath(path, wslTarget) : path }
    }
  }
}

/** Resolved on each open, and kept while closing so its agents stay listed through the exit. */
export function useNotesPlacement(
  worktreeId: string,
  menuMounted: boolean,
  menuOpen: boolean
): NotesPlacement | null {
  const viewTabId = useContext(NotesViewTabContext)
  return useMemo(
    () =>
      recomputeOn([menuOpen], () =>
        menuMounted ? resolveNotesPlacement(useAppStore.getState(), worktreeId, viewTabId) : null
      ),
    [menuMounted, menuOpen, viewTabId, worktreeId]
  )
}
