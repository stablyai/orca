import { mobileTaskFileRoot } from '../../../files/mobile-task-file-root'
import { defineMethod, notShared } from '../../core'
import { WorktreeShow } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { workspaceKeyOfRow } from '../../../../../shared/workspace/identity/workspace-scope'
import { childrenCollapsedProjection } from './worktree-children-collapsed'

export const WORKTREE_SHOW_METHOD = defineMethod({
  name: 'worktree.show',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: WorktreeShow,
  handler: async (params, context) => {
    const { runtime, clientKind, clientCapabilities } = context
    const selected = await runtime.showManagedWorktree(params.worktree, undefined, {
      matchFolders: params.matchFolderWorkspaces === true
    })
    const project = childrenCollapsedProjection(context, params.includeChildrenCollapsed)
    const worktree = project ? project(selected) : selected
    const prov = worktree.orchestrationProvenance
    // Output-only task provenance when the workspace has no saved parent of any kind (#61985).
    const shown =
      !worktree.workspaceLineage && !worktree.crossStoreLineage && prov
        ? {
            ...worktree,
            workspaceLineage: {
              childWorkspaceKey: workspaceKeyOfRow(worktree.id),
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
    const mobileFileRoot =
      clientKind === 'mobile' && clientCapabilities?.includes('mobile.task-folders.v1')
        ? mobileTaskFileRoot(worktree, worktree.identity?.executionHostId ?? worktree.hostId)
        : undefined
    return {
      worktree: shown,
      ...(mobileFileRoot ? { mobileFileRoot } : {}),
      ...(runtime.readBotWorkspacePlace(worktree.id, worktree.hostId) !== null
        ? { botOwned: true as const }
        : {})
    }
  }
})
