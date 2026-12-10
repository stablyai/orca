import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeBelongsToHost } from './repo-host-identity'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

/** Forget an orphaned repoId's workspaces on one confirmed host; files on disk stay. Rejects when a forget fails. */
export async function removeOrphanProjectState(
  set: Set,
  get: Get,
  repoId: string,
  hostId: ExecutionHostId
): Promise<void> {
  const worktreeIds = [
    ...new Set(
      (selectWorktreesByRepo(get())[repoId] ?? [])
        .filter((worktree) => worktreeBelongsToHost(worktree, hostId))
        .map((worktree) => worktree.id)
    )
  ]
  for (const worktreeId of worktreeIds) {
    const result = await get().removeWorktree({ id: worktreeId, executionHostId: hostId }, false, {
      mode: 'forget-local'
    })
    if (!result.ok) {
      throw new Error(result.error)
    }
  }
  try {
    await window.api.repos.removeForHost({ repoId, hostId })
  } catch (error) {
    console.warn('[repos] failed to drop orphaned project residue', error)
  }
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
