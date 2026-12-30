import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'
import type {
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { workspaceRenameDraftKey } from '../workspace-actions/workspace-rename-sheet'

// worktree.set resolves git worktrees only, so a folder workspace or a bot's row offers no swipe.
export function swipeable(row: Worktree, view: WorkspaceListItem['view']): boolean {
  return (
    folderIdOfSelector(row.worktreeId) === undefined &&
    row.botHome !== true &&
    !view.botWorkspace &&
    !view.botFacts
  )
}

// The row keeps its real name; a rename the desktop never took is shown under it.
export function unsavedRename(
  drafts: ReadonlyMap<string, string>,
  hostId: string | undefined,
  row: Worktree
): string | undefined {
  const draft = hostId ? drafts.get(workspaceRenameDraftKey(hostId, row)) : undefined
  return draft?.trim() && draft !== row.displayName ? draft : undefined
}
