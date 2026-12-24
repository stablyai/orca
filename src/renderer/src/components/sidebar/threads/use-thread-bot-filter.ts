import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { findBotByWorkspace } from '../../bots/bot-workspace'
import { selectFolderAncestorsByIdentity } from '../../bots/use-worktree-bot'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { isBotHome } from '../../../../../shared/bots/bot-homes'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useCallback, useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
// 两个选择器排除相同的 Bot 目录和子工作区。
export function useThreadBotFilter(bots: readonly Bot[], groups: readonly BotGroup[]) {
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
  const isBotWorkspace = useCallback(
    (workspace: Worktree) =>
      Boolean(
        findBotByWorkspace(bots, workspace.id, workspace.hostId) ||
        groupHomes.has(physicalWorkspaceOf(workspace.id)) ||
        (bots.length > 0 &&
          ancestors
            .get(getWorktreeHostIdentity(workspace))
            ?.some((folder) =>
              botsByHomeFolder.get(folder.id)?.some((bot) => isBotHome(folder, bot))
            ))
      ),
    [bots, botsByHomeFolder, groupHomes, ancestors]
  )
  return isBotWorkspace
}
