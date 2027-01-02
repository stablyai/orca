import type { AppStoreGet, AppStoreSet } from '../types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktree, DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'
import { beginOrphanProjectRemoval } from '../slices/worktrees/listing/orphan-project-removal-fence'
import { runEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { assertProjectOrphanedOnServer } from './orphan-project-server-check'
import { worktreeBelongsToHost } from './repo-host-identity'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'

/** Forget an orphaned repoId's workspaces on one confirmed host; files on disk stay. Rejects when a forget fails. */
export function removeOrphanProjectState(
  set: AppStoreSet,
  get: AppStoreGet,
  repoId: string,
  hostId: ExecutionHostId
): Promise<void> {
  // Why: suppresses auto-selecting a sibling as each workspace is forgotten in turn.
  const finishFence = beginOrphanProjectRemoval(repoId, hostId)
  return runEnclosingWorktreeRemoval({ hostId, repoId }, () =>
    forgetOrphanProject(set, get, repoId, hostId).finally(finishFence)
  )
}

async function forgetOrphanProject(
  set: AppStoreSet,
  get: AppStoreGet,
  repoId: string,
  hostId: ExecutionHostId
): Promise<void> {
  const wasFiltered = get().filterRepoIds.includes(repoId)
  const host = parseExecutionHostId(hostId)
  const handledIds = new Set<string>()
  const worktreesToRestore = new Map<string, Worktree>()
  const detectedToRestore = new Map<string, DetectedWorktree>()
  let detectedSnapshot: DetectedWorktreeListResult | undefined
  // Why: another host can list a worktree with the same id.
  const isHostRow = (row: Worktree, worktreeId: string): boolean =>
    row.id === worktreeId && worktreeBelongsToHost(row, hostId)
  // Why: a refresh can publish a host row mid-removal; loop until none is left so each gets teardown.
  const forgetHostWorktrees = async (): Promise<void> => {
    for (;;) {
      const state = get()
      const detected = selectDetectedWorktreesByRepo(state)[repoId]
      detectedSnapshot ??= detected
      const pending = [
        ...(selectWorktreesByRepo(state)[repoId] ?? []),
        ...(detected?.worktrees ?? [])
      ].filter(
        (worktree) => worktreeBelongsToHost(worktree, hostId) && !handledIds.has(worktree.id)
      )
      if (pending.length === 0) {
        return
      }
      // Why: main vouches only for its own rows; a paired server owns its rows, even `ssh:` ones it proxies.
      const serverIds = new Set(
        pending.flatMap((worktree) => worktree.runtimeOwnerEnvironmentId?.trim() || [])
      )
      if (host?.kind === 'runtime') {
        serverIds.add(host.environmentId)
      }
      for (const serverId of serverIds) {
        await assertProjectOrphanedOnServer(serverId, repoId)
      }
      const pendingIds = new Set(pending.map((worktree) => worktree.id))
      for (const worktreeId of pendingIds) {
        handledIds.add(worktreeId)
        for (const worktree of selectWorktreesByRepo(state)[repoId] ?? []) {
          if (isHostRow(worktree, worktreeId)) {
            worktreesToRestore.set(worktree.id, worktree)
          }
        }
        for (const worktree of detected?.worktrees ?? []) {
          if (isHostRow(worktree, worktreeId)) {
            detectedToRestore.set(worktree.id, worktree)
          }
        }
        // Why: a local PTY that cannot be proven stopped must keep the row so the user can retry.
        const result = await get().removeWorktree(
          { id: worktreeId, executionHostId: hostId, checkoutId: null },
          false,
          { mode: 'forget-local', requirePhysicalStop: true, requireOrphanedProject: true }
        )
        if (!result.ok) {
          throw new Error(result.error)
        }
      }
    }
  }
  await forgetHostWorktrees()
  try {
    await window.api.repos.removeForHost({
      repoId,
      hostId,
      hostScoped: true,
      requireOrphanedProject: true
    })
  } catch (error) {
    set((s) => {
      const currentWorktrees = selectWorktreesByRepo(s)[repoId] ?? []
      const currentDetected = selectDetectedWorktreesByRepo(s)[repoId] ?? detectedSnapshot
      const restoredWorktrees = [...currentWorktrees]
      const restoredDetected = [...(currentDetected?.worktrees ?? [])]
      for (const worktree of worktreesToRestore.values()) {
        if (!restoredWorktrees.some((row) => isHostRow(row, worktree.id))) {
          restoredWorktrees.push(worktree)
        }
      }
      for (const worktree of detectedToRestore.values()) {
        if (!restoredDetected.some((row) => isHostRow(row, worktree.id))) {
          restoredDetected.push(worktree)
        }
      }
      return {
        worktreesByRepo: {
          ...selectWorktreesByRepo(s),
          ...(restoredWorktrees.length ? { [repoId]: restoredWorktrees } : {})
        },
        detectedWorktreesByRepo: {
          ...selectDetectedWorktreesByRepo(s),
          ...(restoredDetected.length && currentDetected
            ? { [repoId]: { ...currentDetected, worktrees: restoredDetected } }
            : {})
        },
        // Why: an empty filter shows every project, so adding this one would hide the rest.
        filterRepoIds:
          wasFiltered && !s.filterRepoIds.includes(repoId)
            ? [...s.filterRepoIds, repoId]
            : s.filterRepoIds
      }
    })
    throw error
  }
  await forgetHostWorktrees()
  set((s) => {
    const nextWorktrees = { ...selectWorktreesByRepo(s) }
    const remaining = (nextWorktrees[repoId] ?? []).filter(
      (worktree) => !worktreeBelongsToHost(worktree, hostId)
    )
    if (remaining.length > 0) {
      nextWorktrees[repoId] = remaining
    } else {
      delete nextWorktrees[repoId]
    }
    const nextDetected = { ...selectDetectedWorktreesByRepo(s) }
    const detected = nextDetected[repoId]
    if (detected) {
      const remainingDetected = detected.worktrees.filter(
        (worktree) => !worktreeBelongsToHost(worktree, hostId)
      )
      if (remainingDetected.length > 0) {
        nextDetected[repoId] = { ...detected, worktrees: remainingDetected }
      } else {
        delete nextDetected[repoId]
      }
    }
    return {
      worktreesByRepo: nextWorktrees,
      detectedWorktreesByRepo: nextDetected,
      filterRepoIds:
        remaining.length === 0 && !nextDetected[repoId]
          ? s.filterRepoIds.filter((id) => id !== repoId)
          : s.filterRepoIds,
      sortEpoch: s.sortEpoch + 1
    }
  })
}
