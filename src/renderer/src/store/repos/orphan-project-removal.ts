import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { runEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { worktreeBelongsToHost } from './repo-host-identity'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

/** Forget an orphaned repoId's workspaces on one confirmed host; files on disk stay. Rejects when a forget fails. */
export function removeOrphanProjectState(
  set: Set,
  get: Get,
  repoId: string,
  hostId: ExecutionHostId
): Promise<void> {
  // Why: suppresses auto-selecting a sibling as each workspace is forgotten in turn.
  return runEnclosingWorktreeRemoval({ hostId, repoId }, () =>
    forgetOrphanProject(set, get, repoId, hostId)
  )
}

async function forgetOrphanProject(
  set: Set,
  get: Get,
  repoId: string,
  hostId: ExecutionHostId
): Promise<void> {
  const handledIds = new Set<string>()
  // Why: a refresh can publish a host row mid-removal; loop until none is left so each gets teardown.
  const forgetHostWorktrees = async (): Promise<void> => {
    for (;;) {
      const state = get()
      const pendingIds = [
        ...new Set(
          [
            ...(selectWorktreesByRepo(state)[repoId] ?? []),
            ...(selectDetectedWorktreesByRepo(state)[repoId]?.worktrees ?? [])
          ]
            .filter((worktree) => worktreeBelongsToHost(worktree, hostId))
            .map((worktree) => worktree.id)
            .filter((id) => !handledIds.has(id))
        )
      ]
      if (pendingIds.length === 0) {
        return
      }
      for (const worktreeId of pendingIds) {
        handledIds.add(worktreeId)
        // Why: a local PTY that cannot be proven stopped must keep the row so the user can retry.
        const result = await get().removeWorktree(
          { id: worktreeId, executionHostId: hostId },
          false,
          { mode: 'forget-local', requirePhysicalStop: true }
        )
        if (!result.ok) {
          throw new Error(result.error)
        }
      }
    }
  }
  await forgetHostWorktrees()
  try {
    await window.api.repos.removeForHost({ repoId, hostId, hostScoped: true })
  } catch (error) {
    console.warn('[repos] failed to drop orphaned project residue', error)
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
