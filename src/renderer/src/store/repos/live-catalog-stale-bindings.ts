import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { movedProjectForKey, wslMovedProjectOnHost } from './wsl-moved-projects'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'
import { omitRecordKeys } from '../slices/worktrees/teardown/record-key-omission'
import { forgetUnlistedSessionWorkspace } from '../terminals/hydration/unlisted-session-workspaces'

type GhostState = Pick<AppState, 'repos' | 'wslMovedProjects' | 'runtimeEnvironments'>

/** The moved project a WSL host's session key names, when the move journal says it went to that distro. */
function replacedDistroMovedProject(state: GhostState, hostId: string, key: string) {
  return wslMovedProjectOnHost(
    movedProjectForKey(state.wslMovedProjects, key),
    state.runtimeEnvironments,
    hostId
  )
}

/** Hydration's answer for a project its host's known list lacks; only the replaced-distro ghost drops. */
export function unlistedSessionDisposition(
  state: GhostState,
  source: 'live' | 'saved' | null,
  hostId: string,
  key: string
): 'drop' | 'hide' | null {
  if (source === null) {
    return null
  }
  const liveListComplete =
    source === 'live' && state.repos.some((repo) => getRepoExecutionHostId(repo) === hostId)
  return liveListComplete && replacedDistroMovedProject(state, hostId, key) ? 'drop' : 'hide'
}

type Set = Parameters<StateCreator<AppState>>[0]
type Get = Parameters<StateCreator<AppState>>[1]

/**
 * The replaced-distro ghost: a WSL host's live list lacks a project the move journal says went to
 * that distro. Any other unlisted workspace stays hidden, never deleted.
 */
export function dropReplacedDistroSessionWorkspaces(
  set: Set,
  get: Get,
  hostId: string,
  liveRepos: readonly Repo[]
): void {
  // repo.list answers [] before the daemon's store loads, so only a non-empty list is complete.
  if (liveRepos.length === 0) {
    return
  }
  const state = get()
  const staleKeys: string[] = []
  const staleWorktreeIds = new Set<string>()
  const purgedIds = new Set<string>()
  for (const [key, boundHostId] of Object.entries(
    state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  )) {
    const scope = parseWorkspaceKey(key)
    if (boundHostId !== hostId || scope?.type === 'folder') {
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    const parsed = splitWorktreeIdForFilesystem(worktreeId)
    const moved = replacedDistroMovedProject(state, hostId, key)
    if (
      !parsed ||
      !moved ||
      state.repos.some(
        (repo) => repo.id === parsed.repoId && getRepoExecutionHostId(repo) === hostId
      )
    ) {
      continue
    }
    staleKeys.push(key)
    staleWorktreeIds.add(worktreeId)
    // The moved project's own chats (at its old local path) stay on this computer.
    if (parsed.worktreePath !== moved.path) {
      purgedIds.add(worktreeId).add(key)
    }
  }
  if (staleKeys.length === 0) {
    return
  }
  if (purgedIds.size > 0) {
    runAsAutomaticDeselection(() => get().purgeWorktreeTerminalState([...purgedIds]))
  }
  for (const worktreeId of staleWorktreeIds) {
    forgetUnlistedSessionWorkspace(hostId, worktreeId)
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
