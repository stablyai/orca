import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { movedProjectForKey, wslMovedProjectOnHost } from './wsl-moved-projects'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'
import { omitRecordKeys } from '../slices/worktrees/teardown/record-key-omission'
import { repoCatalogSource } from './saved-host-catalog-rows'

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

/**
 * The replaced-distro ghost: a WSL host's live list lacks a project its move journal says went to
 * that distro. Only its placeholder row and binding go; tabs stay and age out, as for any dropped
 * project, because a transient or partial list must never lose them.
 */
export function dropReplacedDistroSessionBindings(
  set: Set,
  get: Get,
  hostId: string,
  liveRepos: readonly Repo[]
): void {
  // repo.list answers [] before the daemon's store loads.
  if (liveRepos.length === 0) {
    return
  }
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
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    if (
      !parsed ||
      !wslMovedProjectOnHost(
        movedProjectForKey(state.wslMovedProjects, key),
        state.runtimeEnvironments,
        hostId
      ) ||
      state.repos.some(
        (repo) => repo.id === parsed.repoId && getRepoExecutionHostId(repo) === hostId
      )
    ) {
      continue
    }
    staleKeys.push(key)
    staleWorktreeIds.add(worktreeId)
  }
  if (staleKeys.length === 0) {
    return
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

/** A live list that landed before the session read gets the same check once bindings exist. */
export function dropReplacedDistroBindingsOfLiveHosts(
  set: Set,
  get: Get,
  bindings: Record<string, ExecutionHostId> | undefined
): void {
  for (const hostId of new globalThis.Set(Object.values(bindings ?? {}))) {
    if (repoCatalogSource(get, hostId) === 'live') {
      const hostRepos = get().repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
      dropReplacedDistroSessionBindings(set, get, hostId, hostRepos)
    }
  }
}
