import type { AppStoreGet, AppStoreSet } from '@/store/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { forgetRemovedWorkspaceContent } from '@/store/slices/worktrees/teardown/removed-workspace-kept-content'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  resolveProjectGroupOwnerHostId,
  runtimeTargetForProjectGroupOwner
} from './project-group-owner-routing'
import { applyProjectGroupDeleteCascade } from './project-group-removal-state'

/** Deletes one host's copy of a group, then drops it and its folder workspaces from the store. */
export async function deleteProjectGroupOnHost(
  set: AppStoreSet,
  get: AppStoreGet,
  groupId: string,
  hostId?: ExecutionHostId
): Promise<boolean> {
  try {
    const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, hostId)
    const target = runtimeTargetForProjectGroupOwner(get(), groupId, hostId)
    if (!target) {
      return false
    }
    const deleted =
      target.kind === 'local'
        ? await window.api.projectGroups.delete({ groupId })
        : (await callRuntimeRpc(target, 'projectGroup.delete', { groupId }, { timeoutMs: 15_000 }))
            .deleted
    if (!deleted) {
      return false
    }
    const before = selectFolderWorkspaces(get())
    set((s) => applyProjectGroupDeleteCascade(s, groupId, ownerHostId))
    if (target.kind === 'environment') {
      const left = new Set(selectFolderWorkspaces(get()))
      forgetRemovedWorkspaceContent(
        target.environmentId,
        before.flatMap((row) => (left.has(row) ? [] : [folderWorkspaceKey(row.id)]))
      )
    }
    return true
  } catch (err) {
    console.error('Failed to delete project group:', err)
    return false
  }
}
