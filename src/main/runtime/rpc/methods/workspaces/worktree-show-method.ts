import { defineMethod, notShared } from '../../core'
import { WorktreeShow } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

export const WORKTREE_SHOW_METHOD = defineMethod({
  name: 'worktree.show',
  ...notShared('workspace'),
  params: WorktreeShow,
  handler: async (params, { runtime }) => {
    const worktree = await runtime.showManagedWorktree(params.worktree, undefined, {
      matchFolders: params.matchFolderWorkspaces === true
    })
    const prov = worktree.orchestrationProvenance
    // Output-only task provenance when the workspace has no saved parent of any kind (#61985).
    const shown =
      !worktree.workspaceLineage && !worktree.crossStoreLineage && prov
        ? {
            ...worktree,
            workspaceLineage: {
              childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
              childInstanceId: worktree.instanceId ?? null,
              origin: 'orchestration' as const,
              capture: {
                source: 'orchestration-context' as const,
                confidence: 'explicit' as const
              },
              taskId: prov.taskId,
              ...(prov.orchestrationRunId ? { orchestrationRunId: prov.orchestrationRunId } : {}),
              createdAt: worktree.createdAt ?? 0
            }
          }
        : worktree
    return {
      worktree: shown,
      ...(runtime.readBotWorkspacePlace(worktree.id, worktree.hostId) !== null
        ? { botOwned: true as const }
        : {})
    }
  }
})
