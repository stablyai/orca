import { randomUUID } from 'node:crypto'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { errorMessage } from '../../../shared/errors/error-message'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  beginWorkspaceCleanupRemovalSnapshotPruneBatch,
  finishWorkspaceCleanupRemovalSnapshotPruneBatch
} from '../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune'
import {
  getRepoExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isRuntimeOwnedSshTarget } from '../../ssh/targets/ssh-target-runtime-ownership'
import { currentRuntime, persistedStore } from './ssh-ipc-context'

export type ConfirmedSshProjects = { projectIds: string[]; worktreeIds: string[] }

// Called inside the SSH target lifecycle. Only retire child sessions after the project is gone.
export function prepareSshProjectRemoval(
  targetId: string,
  { projectIds, worktreeIds }: ConfirmedSshProjects
): { remaining: () => string[]; remove: () => Promise<string | undefined> } {
  const store = persistedStore
  const runtime = currentRuntime
  const target = store?.getSshTarget(targetId)
  if (!store || !runtime || !target || isRuntimeOwnedSshTarget(target)) {
    throw new Error('SSH target unavailable')
  }
  if (
    [projectIds, worktreeIds].some(
      (ids) => !Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)
    )
  ) {
    throw new Error('Invalid SSH project selection')
  }
  const hostId = toSshExecutionHostId(targetId)
  const owned = () => store.getRepos().filter((repo) => getRepoExecutionHostId(repo) === hostId)
  const remove = async () => {
    const projects = owned()
    const confirmed = new Set(projectIds)
    // The window may still list projects already gone, but it cannot confirm a newly added one.
    if (projects.some((repo) => !confirmed.has(repo.id))) {
      return
    }
    const directory = store.getProfileStorageDirectory()
    let failure: string | undefined
    const batch = { batchId: randomUUID() }
    beginWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
    try {
      for (const repo of projects) {
        const current = store.getRepoForHost(repo.id, hostId)
        if (!current || current.addedAt !== repo.addedAt || current.path !== repo.path) {
          continue
        }
        // Cleanup can fail after the row was removed. The catalog decides what needs a retry.
        await runtime.removeProject(repo).catch((error) => {
          console.warn('[ssh] Could not finish project removal', error)
        })
      }
      // Another window may already have removed a confirmed root. Retire only listed children.
      for (const id of new Set(worktreeIds)) {
        const repoId = getRepoIdFromWorktreeId(id)
        await yieldToHost()
        if (!confirmed.has(repoId) || store.getRepoForHost(repoId, hostId)) {
          continue
        }
        try {
          await runtime.removeWorktreeMetadataAndHistory(store, id, hostId, {
            snapshotPruneBatchId: batch.batchId
          })
        } catch (error) {
          failure ??= errorMessage(error)
        }
      }
      return failure
    } finally {
      await finishWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
    }
  }
  return { remaining: () => owned().map((repo) => repo.id), remove }
}
