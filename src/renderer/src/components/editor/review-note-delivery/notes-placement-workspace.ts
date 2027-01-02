import { createContext, useContext, useMemo } from 'react'
import { sidebarParentIdentityReader } from '@/attention/unread/unread-badge-parent-identities'
import { canLaunchSourceControlSectionAgentInPlace } from '@/components/right-sidebar/source-control/ai/section-agent-placement'
import {
  getLocalWslDropTarget,
  toLocalWslDropPath
} from '@/components/terminal-pane/input/file-drop/terminal-drop-local-wsl'
import { isAbsolutePathLike } from '@/components/editor/view-mode/editor-panel-file-mode'
import { joinHostRelativeFilePath } from '@/lib/path'
import { recomputeOn } from '@/lib/recompute-on'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { useAppStore } from '@/store/index'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import {
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { withoutCompanionCheckouts } from '#shared/worktree/visibility/companion-checkouts'

/** The tab showing the editor; a folder workspace's tabs show its attached repos' files. */
export const NotesViewTabContext = createContext<string | null | undefined>(undefined)

type NotesPlacement = {
  workspaceId: string
  toAgentPath: (filePath: string) => string
  /** The notes' own checkout is no workspace, as in a multi-repo one, so a new agent can only open here. */
  takesNewAgents: boolean
}

/** Absolute paths of `worktreeId`, for an agent that works in another workspace of its host. */
export function resolveNotesPathForAgent(
  state: AppState,
  worktreeId: string,
  agentWorkspaceId: string
): NotesPlacement['toAgentPath'] | null {
  const repoPath = selectKnownWorktreeById(state, worktreeId)?.path
  const workspacePath = selectKnownWorktreeById(state, agentWorkspaceId)?.path
  if (!repoPath || !workspacePath) {
    return null
  }
  const wslTarget = getLocalWslDropTarget(state, agentWorkspaceId, workspacePath)
  return (filePath) => {
    const path = isAbsolutePathLike(filePath)
      ? filePath
      : joinHostRelativeFilePath(repoPath, filePath)
    return wslTarget ? toLocalWslDropPath(path, wslTarget) : path
  }
}

/** A multi-repo workspace's checkouts can be listed while the sidebar still hides them. */
function isWorkspaceOfItsOwn(
  state: AppState,
  worktreeId: string,
  placementWorkspaceId: string
): boolean {
  const checkout = findFirstIndexedWorktree(selectWorktreesByRepo(state), worktreeId)
  const placement = selectKnownWorktreeById(state, placementWorkspaceId)
  return Boolean(
    checkout && (!placement || withoutCompanionCheckouts([placement, checkout]).includes(checkout))
  )
}

/** The workspace the sidebar nests this one under. */
function parentWorkspaceId(state: AppState, worktreeId: string): string | null {
  const worktree = selectKnownWorktreeById(state, worktreeId)
  const parent = worktree && sidebarParentIdentityReader(state)(getWorktreeHostIdentity(worktree))
  return parent ? getWorktreeIdFromHostIdentity(parent) : null
}

/** The other workspace showing these notes, else the parent workspace; null when there is none or it is on another host. */
function resolveNotesPlacement(
  state: AppState,
  worktreeId: string,
  viewTabId: string | null | undefined
): NotesPlacement | null {
  const viewedIn = viewTabId && editorTabWorkspace(state.unifiedTabsByWorktree, viewTabId)
  const viewedElsewhere = Boolean(viewedIn && viewedIn !== worktreeId)
  const placementWorkspaceId = viewedElsewhere ? viewedIn : parentWorkspaceId(state, worktreeId)
  if (!placementWorkspaceId) {
    return null
  }
  // Absolute, because agents listed here can run in the folder or in one of its repos.
  const toAgentPath = canLaunchSourceControlSectionAgentInPlace(
    state,
    worktreeId,
    placementWorkspaceId
  )
    ? resolveNotesPathForAgent(state, worktreeId, placementWorkspaceId)
    : null
  return (
    toAgentPath && {
      workspaceId: placementWorkspaceId,
      toAgentPath,
      takesNewAgents:
        viewedElsewhere && !isWorkspaceOfItsOwn(state, worktreeId, placementWorkspaceId)
    }
  )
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
