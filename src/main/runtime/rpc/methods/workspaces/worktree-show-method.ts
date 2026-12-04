import { defineMethod } from '../../core'
import { WorktreeShow } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  readBoardStatusesForLabels,
  withWorkspaceStatusLabel
} from '../../../../../shared/workspace/status/workspace-status-listing'

export const WORKTREE_SHOW_METHOD = defineMethod({
  name: 'worktree.show',
  permission: 'workspace',
  params: WorktreeShow,
  handler: async (params, { runtime }) => {
    const worktree = await runtime.showManagedWorktree(params.worktree, undefined, {
      matchFolders: params.matchFolderWorkspaces === true
    })
    return {
      worktree: withWorkspaceStatusLabel(
        worktree,
        readBoardStatusesForLabels(() => runtime.getUIState().workspaceStatuses)
      ),
      ...(runtime.readBotWorkspacePlace(worktree.id, worktree.hostId) !== null
        ? { botOwned: true as const }
        : {})
    }
  }
})
