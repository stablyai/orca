import { cleanupGate, cleanupTarget } from '../../../../workspaces/removal/cleanup-gate'
import { mobileTaskFileRoot } from '../../../files/mobile-task-file-root'
import { defineMethod, notShared } from '../../core'
import { WorktreeShow } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import {
  folderIdOfSelector,
  workspaceKeyOfRow
} from '../../../../../shared/workspace/identity/workspace-scope'

export const WORKTREE_SHOW_METHOD = defineMethod({
  name: 'worktree.show',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
  params: WorktreeShow,
  handler: async (params, { runtime, clientKind, clientCapabilities }) => {
    const read = () =>
      runtime.parts.catalog.showManagedWorktree(params.worktree, params.hostId, {
        matchFolders: params.matchFolderWorkspaces === true
      })
    let before = cleanupGate.generation
    let worktree = await read()
    if (before !== cleanupGate.generation) {
      const original = worktree
      before = cleanupGate.generation
      worktree = await read()
      if (
        worktree.id !== original.id ||
        worktree.hostId !== original.hostId ||
        worktree.instanceId !== original.instanceId
      ) {
        throw new Error('The workspace changed during inspection. Inspect it again.')
      }
    }
    const folderId = folderIdOfSelector(worktree.id)
    const instance =
      worktree.instanceId ??
      (folderId ? cleanupGate.folderInstance(folderId, worktree.path) : undefined)
    const target = cleanupTarget(
      worktree.id,
      worktree.identity?.executionHostId ?? worktree.hostId,
      worktree.instanceId ?? folderId,
      worktree.path
    )
    const stateRevision =
      before === cleanupGate.generation ? cleanupGate.revision(target) : undefined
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
      worktree: {
        ...shown,
        ...(instance ? { instanceId: instance } : {}),
        ...(stateRevision ? { stateRevision } : {})
      },
      ...(mobileFileRoot ? { mobileFileRoot } : {}),
      ...(runtime.parts.bots.readBotWorkspacePlace(worktree.id, worktree.hostId) !== null
        ? { botOwned: true as const }
        : {})
    }
  }
})
