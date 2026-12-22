import { randomUUID } from 'node:crypto'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { errorMessage } from '../../../shared/errors/error-message'
import { getRepoIdFromWorktreeId, getRepoMainWorktreeId } from '../../../shared/worktree/id'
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

// Called inside the SSH target lifecycle. Retire confirmed workspaces only once their project is gone.
export function prepareSshProjectRemoval(
  targetId: string,
  { projectIds, worktreeIds }: ConfirmedSshProjects
): { remaining: () => string[]; remove: () => Promise<void> } {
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
    const selected = new Set(worktreeIds)
    for (const repo of projects) {
      selected.add(getRepoMainWorktreeId(repo))
    }
    const byProject = Map.groupBy(selected, getRepoIdFromWorktreeId)
    const directory = store.getProfileStorageDirectory()
    let failure: string | undefined
    const recordFailure = (error: unknown) => {
      failure ??= errorMessage(error)
    }
    const retire = async (repoId: string) => {
      const ids = byProject.get(repoId)
      if (!ids) {
        return
      }
      byProject.delete(repoId)
      const batch = { batchId: randomUUID() }
      beginWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
      try {
        for (const [index, id] of ids.entries()) {
          if (index > 0) {
            await yieldToHost()
          }
          if (store.getRepoForHost(repoId, hostId)) {
            break
          }
          await runtime
            .removeWorktreeMetadataAndHistory(store, id, hostId, {
              snapshotPruneBatchId: batch.batchId
            })
            .catch(recordFailure)
        }
      } finally {
        await finishWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
      }
    }
    for (const repo of projects) {
      await runtime
        .removeProject(repo, {
          isCurrent: () => {
            const current = store.getRepoForHost(repo.id, hostId)
            return current?.addedAt === repo.addedAt && current.path === repo.path
          },
          retireWorkspaces: () => retire(repo.id).catch(recordFailure)
        })
        .catch((error) => {
          console.warn('[ssh] Could not finish project removal', error)
        })
    }
    // Another caller or a partial failure can leave a confirmed root already gone.
    for (const repoId of byProject.keys()) {
      if (confirmed.has(repoId) && !store.getRepoForHost(repoId, hostId)) {
        await yieldToHost()
        await retire(repoId).catch(recordFailure)
      }
    }
    // Keep the saved host if any confirmed cleanup failed, even after its last project is gone.
    if (failure !== undefined) {
      throw new Error(failure)
    }
  }
  return { remaining: () => owned().map((repo) => repo.id), remove }
}
