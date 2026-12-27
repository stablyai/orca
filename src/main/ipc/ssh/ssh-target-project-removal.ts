import { randomUUID } from 'node:crypto'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  splitWorktreeId,
  worktreeIdentityKey
} from '../../../shared/worktree/id'
import {
  beginWorkspaceCleanupRemovalSnapshotPruneBatch,
  finishWorkspaceCleanupRemovalSnapshotPruneBatch
} from '../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune'
import {
  getRepoExecutionHostId,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { isRuntimeOwnedSshTarget } from '../../ssh/targets/ssh-target-runtime-ownership'
import { currentRuntime, persistedStore } from '../../ssh/application/ssh-application-context'

export type ConfirmedSshProjects = {
  projectIds: string[]
  worktreeIds: string[]
  workspaceDisplayNames?: Record<string, string>
}

// Called inside the SSH target lifecycle. Retire confirmed workspaces only once their project is gone.
export function prepareSshProjectRemoval(
  targetId: string,
  selection?: ConfirmedSshProjects
): { remaining: () => string[]; remove: () => Promise<void> } {
  const { projectIds, worktreeIds, workspaceDisplayNames } = selection ?? {
    projectIds: [],
    worktreeIds: []
  }
  const store = persistedStore
  const runtime = currentRuntime
  const target = store?.getSshTarget(targetId)
  if (!store || !runtime || !target || isRuntimeOwnedSshTarget(target)) {
    throw new Error('SSH target unavailable')
  }
  if (
    [projectIds, worktreeIds].some(
      (ids) => !Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)
    ) ||
    (workspaceDisplayNames !== undefined &&
      (typeof workspaceDisplayNames !== 'object' ||
        workspaceDisplayNames === null ||
        Array.isArray(workspaceDisplayNames) ||
        Object.values(workspaceDisplayNames).some((name) => typeof name !== 'string')))
  ) {
    throw new Error('Invalid SSH project selection')
  }
  const hostId = toSshExecutionHostId(targetId)
  const owned = () =>
    selection ? store.getRepos().filter((repo) => getRepoExecutionHostId(repo) === hostId) : []
  const confirmed = new Set(projectIds)
  const initial = new Map(
    owned().map((repo) => [repo.id, { addedAt: repo.addedAt, path: repo.path }])
  )
  let generation = target.generation
  let pending = target.pendingWorkspaceCleanup
  const isCurrentRegistration = () => {
    const live = store.getSshTarget(targetId)
    return (
      live !== undefined &&
      live.generation === generation &&
      live.pendingWorkspaceCleanup === pending
    )
  }
  const savePending = async (ids: string[]) => {
    if (!isCurrentRegistration()) {
      throw new Error('SSH target unavailable')
    }
    generation ??= store.parts.sshTargets.allocateSshTargetGeneration()
    pending = ids.length ? { generation, worktreeIds: ids } : undefined
    store.parts.sshTargets.updateSshTarget(targetId, {
      generation,
      pendingWorkspaceCleanup: pending
    })
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
  }
  const remove = async () => {
    const projects = owned()
    // The window may still list projects already gone, but it cannot confirm a newly added one.
    if (projects.some((repo) => !confirmed.has(repo.id))) {
      return
    }
    const selected = new Set(worktreeIds.filter((id) => confirmed.has(getRepoIdFromWorktreeId(id))))
    const unselected: string[] = []
    if (pending && pending.generation === generation && Array.isArray(pending.worktreeIds)) {
      for (const id of pending.worktreeIds) {
        const repoId = typeof id === 'string' && splitWorktreeId(id)?.repoId
        if (!repoId) {
          continue
        }
        if (confirmed.has(repoId) || !store.getRepoForHost(repoId, hostId)) {
          selected.add(id)
        } else {
          // A host-only retry can fail on another child. Keep the surviving project's scope.
          unselected.push(id)
        }
      }
    }
    for (const repo of projects) {
      selected.add(getRepoMainWorktreeId(repo))
    }
    if (!selected.size) {
      return
    }
    // After a restart the dialog can only list surviving roots. Save its scope before deleting any.
    await savePending([...selected, ...unselected])
    const byProject = Map.groupBy(selected, getRepoIdFromWorktreeId)
    const displayNamesByRepo = new Map<string, Map<string, string>>()
    const rememberDisplayName = (repoId: string, worktreeId: string, name: unknown) => {
      const trimmed = typeof name === 'string' ? name.trim() : ''
      if (!trimmed) {
        return
      }
      let names = displayNamesByRepo.get(repoId)
      if (!names) {
        names = new Map()
        displayNamesByRepo.set(repoId, names)
      }
      names.set(worktreeId, trimmed)
    }
    if (workspaceDisplayNames) {
      for (const id of selected) {
        if (Object.hasOwn(workspaceDisplayNames, id)) {
          rememberDisplayName(getRepoIdFromWorktreeId(id), id, workspaceDisplayNames[id])
        }
      }
    }
    const repoOwnerCounts = new Map<string, number>()
    for (const repo of store.getRepos()) {
      repoOwnerCounts.set(repo.id, (repoOwnerCounts.get(repo.id) ?? 0) + 1)
    }
    // Capture persisted pinned names before removeProjectForHost prunes worktreeMeta.
    for (const repoId of byProject.keys()) {
      const soleHostOwner =
        repoOwnerCounts.get(repoId) === 1 && store.getRepoForHost(repoId, hostId) !== undefined
      for (const [id, meta] of Object.entries(store.getAllWorktreeMetaForHost(hostId, repoId))) {
        if (!meta.hostId && !soleHostOwner) {
          continue
        }
        if (meta.displayNameIsPinned !== false) {
          rememberDisplayName(repoId, id, meta.displayName)
        }
      }
    }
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
      const displayNames = displayNamesByRepo.get(repoId)
      displayNamesByRepo.delete(repoId)
      if (displayNames && isCurrentRegistration() && !store.getRepoForHost(repoId, hostId)) {
        for (const [id, displayName] of displayNames) {
          try {
            store.parts.automations.snapshotAutomationRunWorkspaceDisplayName(
              hostWorktreeTarget({ id, hostId }),
              displayName
            )
          } catch (error) {
            console.warn('[ssh] Could not snapshot automation workspace name', error)
          }
        }
      }
      const batch = { batchId: randomUUID() }
      beginWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
      try {
        for (const [index, id] of ids.entries()) {
          if (index > 0) {
            await yieldToHost()
          }
          if (!isCurrentRegistration() || store.getRepoForHost(repoId, hostId)) {
            break
          }
          try {
            await runtime.parts.workspaceRemoval.removeWorktreeMetadataAndHistory(
              store,
              id,
              hostId,
              {
                snapshotPruneBatchId: batch.batchId
              }
            )
            selected.delete(id)
          } catch (error) {
            recordFailure(error)
          }
        }
      } finally {
        await finishWorkspaceCleanupRemovalSnapshotPruneBatch(directory, batch)
      }
    }
    for (const repo of projects) {
      await runtime
        .removeProject(repo, {
          isCurrent: () => {
            const live = store.getRepoForHost(repo.id, hostId)
            return (
              isCurrentRegistration() && live?.addedAt === repo.addedAt && live.path === repo.path
            )
          },
          retireWorkspaces: () => retire(repo.id).catch(recordFailure)
        })
        .catch((error) => {
          console.warn('[ssh] Could not finish project removal', error)
        })
    }
    // Another caller or a partial failure can leave a confirmed root already gone.
    for (const repoId of byProject.keys()) {
      if (!store.getRepoForHost(repoId, hostId)) {
        await yieldToHost()
        await retire(repoId).catch(recordFailure)
      }
    }
    await savePending([...selected, ...unselected])
    // Keep the saved host if any confirmed cleanup failed, even after its last project is gone.
    if (failure !== undefined) {
      throw new Error(failure)
    }
  }
  const remaining = (): string[] => {
    const surviving = owned()
    if (!surviving.length) {
      return []
    }
    const unchanged = new Set<string>()
    const byKey = new Map<string, string>()
    const add = (id: string) => {
      const key = worktreeIdentityKey(id)
      if (!byKey.has(key)) {
        byKey.set(key, id)
      }
    }
    for (const repo of surviving) {
      add(getRepoMainWorktreeId(repo))
      const prior = initial.get(repo.id)
      if (
        confirmed.has(repo.id) &&
        prior &&
        prior.addedAt === repo.addedAt &&
        prior.path === repo.path
      ) {
        unchanged.add(repo.id)
      }
    }
    for (const id of worktreeIds) {
      const parsed = splitWorktreeId(id)
      if (parsed?.repoId && parsed.worktreePath && unchanged.has(parsed.repoId)) {
        add(id)
      }
    }
    return [...byKey.values()]
  }
  return { remaining, remove }
}
