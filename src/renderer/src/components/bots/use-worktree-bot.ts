import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useBots } from '@/lib/bot-catalog'
import { isBotHome } from '../../../../shared/bots/bot-homes'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

export { selectFolderAncestorsByIdentity }

type BotWorkerRow = Pick<Worktree, 'id' | 'hostId'>

const NO_FOLDERS: readonly FolderWorkspace[] = []

/** The bot whose home this workspace sits under, while Hide bot workspaces is off and it shows in its project too. */
export function useWorktreeBot(worktree: BotWorkerRow, botsEnabled: boolean): Bot | null {
  // One subscription per card; absent reads as on, like the persisted default.
  const folders = useAppStoreWithHostStatuses((s, statuses) =>
    botsEnabled && s.hideBotCreatedWorkspaces === false
      ? selectFolderAncestors(s, statuses, worktree)
      : NO_FOLDERS
  )
  return botOfFolders(folders, useBots(folders.length > 0))
}

/** The bot owning the nearest of `folders` that is a bot's home. */
export function botOfFolders(
  folders: readonly FolderWorkspace[],
  bots: readonly Bot[]
): Bot | null {
  for (let i = 0; i < folders.length; i += 1) {
    const folder = folders[i]
    for (let j = 0; j < bots.length; j += 1) {
      if (isBotHome(folder, bots[j])) {
        return bots[j]
      }
    }
  }
  return null
}

/** The folder workspaces the sidebar nests this workspace beneath, nearest first. */
export function selectFolderAncestors(
  state: AppState,
  statuses: RuntimeStatuses,
  worktree: BotWorkerRow
): readonly FolderWorkspace[] {
  return (
    selectFolderAncestorsByIdentity(state, statuses).get(getWorktreeHostIdentity(worktree)) ??
    NO_FOLDERS
  )
}
