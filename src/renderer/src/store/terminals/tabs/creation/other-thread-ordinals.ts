import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { terminalOrdinalOf } from '#shared/workspace-layout/terminal-topology/terminal-tab-ordinal'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'

/** Threads without a project have a folder each but one list, so their terminals share one count. */
export function otherThreadOrdinals(
  s: Pick<AppState, 'folderWorkspaces' | 'tabsByWorktree'>,
  worktreeId: string
): number[] {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type !== 'folder') {
    return []
  }
  const homes = selectFolderWorkspaces(s).filter(({ projectGroupId }) =>
    isThreadHomeRequestOrGroup(projectGroupId)
  )
  if (!homes.some(({ id }) => id === scope.folderWorkspaceId)) {
    return []
  }
  const used = new Set<number>()
  for (const { id } of homes) {
    const key = folderWorkspaceKey(id)
    for (const tab of key === worktreeId ? [] : (s.tabsByWorktree[key] ?? [])) {
      // An agent names its own row, so its number never shows.
      const ordinal = tab.launchAgent ? null : terminalOrdinalOf(tab)
      if (ordinal !== null) {
        used.add(ordinal)
      }
    }
  }
  return [...used]
}
