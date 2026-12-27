import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  isLocalWslMoveRow,
  readableWslMoveFence,
  WslMoveProjectFencedError
} from './wsl-move-scope-guard'

/**
 * Deleting a group ungroups its repos and drops or rekeys its folders, so a group holding a project
 * a move has fenced waits for the move, as every other edit to it does. A moved project doesn't
 * block it; an unreadable journal leaves removal to the session guards, which keep WSL folders' chats.
 */
export function assertWslMoveProjectGroupsDeletable(
  state: Pick<PersistedState, 'repos' | 'folderWorkspaces'>,
  groupIds: ReadonlySet<string>
): void {
  const fenced = readableWslMoveFence()?.fenced
  if (!fenced || (fenced.repoIds.size === 0 && fenced.folderWorkspaceIds.size === 0)) {
    return
  }
  const blocked =
    state.repos.some(
      (repo) =>
        !!repo.projectGroupId &&
        groupIds.has(repo.projectGroupId) &&
        isLocalWslMoveRow(repo) &&
        fenced.repoIds.has(repo.id)
    ) ||
    (state.folderWorkspaces ?? []).some(
      (folder) =>
        groupIds.has(folder.projectGroupId) &&
        isLocalWslMoveRow(folder) &&
        fenced.folderWorkspaceIds.has(folder.id)
    )
  if (blocked) {
    throw new WslMoveProjectFencedError()
  }
}
