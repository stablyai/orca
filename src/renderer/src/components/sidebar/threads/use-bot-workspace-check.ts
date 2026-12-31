import { useCallback, useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import { useAppStoreFields, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isBotHome } from '#shared/bots/workspaces/bot-homes'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'

/** Bot and group homes stay separate even when Threads lists a bot's project workspaces. */
export function useBotWorkspaceCheck(threadListOnly = false): (workspace: Worktree) => boolean {
  const showBotWorkspaces = useAppStoreKeyWhen(
    threadListOnly,
    'hideBotCreatedWorkspaces',
    (hide) => hide === false,
    false
  )
  const bots = useBots()
  const groups = useBotGroups()
  const statuses = useRuntimeStatusByEnvironmentId()
  const ancestors = useAppStoreFields(
    [
      'worktreesByRepo',
      'worktreeLineageById',
      'crossStoreLineageByStoreKey',
      'ownLineageInstallationId',
      'removedRuntimeEnvironmentIds',
      'pendingSidebarParents',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) => selectFolderAncestorsByIdentity(state, statuses)
  )
  const botsByHomeFolder = useMemo(() => Map.groupBy(bots, (bot) => bot.folderWorkspaceId), [bots])
  const groupHomes = useMemo(
    () => new Set<string>(groups.map((group) => folderWorkspaceKey(group.folderWorkspaceId))),
    [groups]
  )
  return useCallback(
    (workspace: Worktree) => {
      if (
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        groupHomes.has(physicalWorkspaceOf(workspace.id))
      ) {
        return true
      }
      if (workspace.botOwner) {
        return !showBotWorkspaces
      }
      return Boolean(
        bots.length > 0 &&
        ancestors
          .get(getWorktreeHostIdentity(workspace))
          ?.some((folder) => botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot)))
      )
    },
    [bots, botsByHomeFolder, groupHomes, ancestors, showBotWorkspaces]
  )
}
