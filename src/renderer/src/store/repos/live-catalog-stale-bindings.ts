import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { findWslMovedProjectForWorkspace } from './wsl-moved-projects'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'
import { omitRecordKeys } from '../slices/worktrees/teardown/record-key-omission'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

/** Only a host's live project list proves a restored session's project gone: drop its workspace. */
export function dropSessionBindingsLiveListLacks(set: Set, get: Get, hostId: string): void {
  const state = get()
  const staleKeys: string[] = []
  const staleWorktreeIds = new Set<string>()
  for (const [key, boundHostId] of Object.entries(
    state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  )) {
    const scope = parseWorkspaceKey(key)
    if (boundHostId !== hostId || scope?.type === 'folder') {
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if (
      !state.repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
    ) {
      staleKeys.push(key)
      staleWorktreeIds.add(worktreeId)
    }
  }
  if (staleKeys.length === 0) {
    return
  }
  // A moved project's chats stay on this computer, as the hydration purge keeps them.
  const purged = staleKeys.filter((key) => !findWslMovedProjectForWorkspace(state, key))
  if (purged.length > 0) {
    const ids = purged.flatMap((key) => {
      const scope = parseWorkspaceKey(key)
      return scope?.type === 'worktree' ? [scope.worktreeId, key] : [key]
    })
    runAsAutomaticDeselection(() => get().purgeWorktreeTerminalState([...new Set(ids)]))
  }
  set((s) => {
    let worktreesChanged = false
    const worktreesByRepo = Object.fromEntries(
      Object.entries(selectWorktreesByRepo(s)).map(([repoId, rows]) => {
        const kept = rows.filter((row) => !(staleWorktreeIds.has(row.id) && row.hostId === hostId))
        worktreesChanged ||= kept.length !== rows.length
        return [repoId, kept]
      })
    )
    return {
      restoredRuntimeHostIdByWorkspaceSessionKey: omitRecordKeys(
        s.restoredRuntimeHostIdByWorkspaceSessionKey,
        staleKeys
      ),
      ...(worktreesChanged ? { worktreesByRepo, sortEpoch: s.sortEpoch + 1 } : {})
    }
  })
}
