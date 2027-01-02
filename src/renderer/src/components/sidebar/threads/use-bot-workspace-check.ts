import { useCallback, useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { isBotHome } from '#shared/bots/workspaces/bot-homes'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'

/** Bot and group homes always count. The thread list otherwise follows Hide bot workspaces, as Projects does. */
export function useBotWorkspaceCheck(threadListOnly = false): (workspace: Worktree) => boolean {
  const hiddenFromProjects = useBotHiddenWorktreeIdentities(threadListOnly)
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
      const identity = getWorktreeHostIdentity(workspace)
      if (threadListOnly) {
        return hiddenFromProjects.has(identity)
      }
      return Boolean(
        workspace.botOwner ||
        (bots.length > 0 &&
          ancestors
            .get(identity)
            ?.some((folder) =>
              botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot))
            ))
      )
    },
    [bots, botsByHomeFolder, groupHomes, ancestors, threadListOnly, hiddenFromProjects]
  )
}
