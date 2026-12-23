import { useCallback, useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { findBotByWorkspace } from '../../bots/bot-workspace'
import { selectFolderAncestorsByIdentity } from '../../bots/use-worktree-bot'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { isBotHome } from '../../../../../shared/bots/bot-homes'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Worktree } from '../../../../../shared/worktree/types'

/** Which workspaces are a bot's, and which are group rooms. */
export function useThreadBots() {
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
  const isBotRoom = useCallback(
    (workspace: Worktree) => groupHomes.has(physicalWorkspaceOf(workspace.id)),
    [groupHomes]
  )
  const isBotWorkspace = useCallback(
    (workspace: Worktree) =>
      Boolean(
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        isBotRoom(workspace) ||
        (bots.length > 0 &&
          ancestors
            .get(getWorktreeHostIdentity(workspace))
            ?.some((folder) =>
              botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot))
            ))
      ),
    [bots, botsByHomeFolder, isBotRoom, ancestors]
  )
  return { isBotWorkspace, isBotRoom }
}
