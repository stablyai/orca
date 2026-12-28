import {
  WorktreeCheckpointGet,
  WorktreeCheckpointHistory,
  WorktreeCheckpointSet
} from '#shared/rpc-contract/workspaces/worktree-checkpoint'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { defineMethod, type RpcContext } from '../../core'
import { resolveKeyedFolderWorkspaceFromStore } from '../../../workspaces/catalog/workspace-selector-candidates'
import {
  appendCheckpoint,
  checkpointHistory,
  getCheckpoint
} from '../../../workspaces/checkpoints/checkpoint-store'
function profile(runtime: RpcContext['runtime']) {
  const store = runtime.parts.host.requireStore()
  const directory = store.getProfileStorageDirectory()
  if (!directory) {
    throw new Error('Workspace checkpoints require a runtime profile directory.')
  }
  return { store, directory }
}
async function resolveTarget(runtime: RpcContext['runtime'], selector: string) {
  const { store, directory } = profile(runtime)
  const row = await runtime.parts.catalog.showManagedWorktree(selector, undefined, {
    matchFolders: true
  })
  const host = row.identity?.executionHostId ?? row.hostId
  const instanceId = row.instanceId
  const folder = folderIdOfSelector(row.id)
  const series =
    folder && host
      ? `folder:${encodeURIComponent(host)}:${encodeURIComponent(folder)}`
      : worktreeMetaIdentityKey(row.id, { hostId: host, instanceId })
  if (!host || !series) {
    throw new Error('Refresh the workspace catalog and select a workspace with a stable identity.')
  }
  const verifyTarget = () => {
    if (
      runtime.parts.host.requireStore() !== store ||
      store.getProfileStorageDirectory() !== directory ||
      store.isWritesFrozen?.()
    ) {
      throw new Error('Runtime profile changed or is closing. Read the checkpoint again.')
    }
    const exists = folder
      ? resolveKeyedFolderWorkspaceFromStore(store, row.id, host)?.executionHostId === host
      : store.getRepoForHost(row.repoId, host) &&
        store.peekWorktreeMetaForHost(row.id, host)?.instanceId === instanceId
    if (!exists) {
      throw new Error('Workspace changed or was removed. Read the checkpoint again.')
    }
  }
  return { directory, target: { series, host, workspace: row.displayName }, verifyTarget }
}
export const WORKTREE_CHECKPOINT_METHODS = [
  defineMethod({
    name: 'worktree.checkpoint.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorktreeCheckpointGet,
    handler: async (params, { runtime }) => {
      if ('series' in params) {
        const result = await getCheckpoint(
          profile(runtime).directory,
          params.series,
          params.version
        )
        if (!result.checkpoint) {
          throw new Error('Checkpoint series not found')
        }
        return result
      }
      const { directory, target, verifyTarget } = await resolveTarget(runtime, params.worktree)
      verifyTarget()
      return getCheckpoint(directory, target.series, params.version)
    }
  }),
  defineMethod({
    name: 'worktree.checkpoint.set',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorktreeCheckpointSet,
    handler: async (params, { runtime }) => {
      const { directory, target, verifyTarget } = await resolveTarget(runtime, params.worktree)
      verifyTarget()
      return appendCheckpoint(directory, target, params, verifyTarget)
    }
  }),
  defineMethod({
    name: 'worktree.checkpoint.history',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorktreeCheckpointHistory,
    handler: async (params, { runtime }) => {
      if (!('worktree' in params)) {
        return checkpointHistory(
          profile(runtime).directory,
          'series' in params ? params.series : undefined,
          params.limit,
          params.before
        )
      }
      const { directory, target, verifyTarget } = await resolveTarget(runtime, params.worktree)
      verifyTarget()
      return checkpointHistory(directory, target.series, params.limit, params.before)
    }
  })
] as const
