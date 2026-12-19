import type { Store } from '../../persistence/loading-store/store'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { getOtherProfileWorktreeIdsForHistoryGc } from '../../orca-profiles/catalog/other-profile-workspace-catalog'
import {
  addWorkspaceSessionWorktreeOwners,
  createWorktreeOwnerCandidateCollector
} from '../../persistence/restoring-sessions/session-worktree-ownership'
import type { HistoryGcOwners } from './terminal-history-gc'

export function getActiveProfileHistoryWorktreeIds(
  store: Pick<Store, 'getAllWorktreeMeta' | 'getFolderWorkspaces'>
): Set<string> {
  const live = new Set<string>()
  for (const [worktreeId, meta] of Object.entries(store.getAllWorktreeMeta())) {
    live.add(worktreeId)
    // A renamed worktree's panes keep session ids that embed its old path.
    meta.priorWorktreeIds?.forEach((id) => live.add(id))
  }
  for (const workspace of store.getFolderWorkspaces()) {
    live.add(folderWorkspaceKey(workspace.id))
  }
  return live
}

/** Include git and folder:<id> PTY workspace keys; omitting folder workspaces makes their live shell history appear orphaned. */
export function getKnownWorktreeIdsForHistoryGc(
  store: Pick<
    Store,
    | 'getAllWorktreeMeta'
    | 'getFolderWorkspaces'
    | 'getRepos'
    | 'getWorkspaceSession'
    | 'getWorkspaceSessionHostIds'
  >,
  readOtherProfiles = getOtherProfileWorktreeIdsForHistoryGc
): Omit<HistoryGcOwners, 'liveSessionIds'> {
  const live = getActiveProfileHistoryWorktreeIds(store)
  // History spans profiles; include all owners. If any profile is unreadable, return empty (prune nothing), never a destructive partial set.
  const others = readOtherProfiles()
  if (others.unreadableProfiles > 0) {
    console.warn(
      `[pty:history:gc] Skipping GC: ${others.unreadableProfiles} profile(s) could not be read`
    )
    return { liveWorktreeIds: new Set(), localRepoPaths: new Map(), referencedSessionIds }
  }
  for (const id of others.ids) {
    live.add(id)
  }
  // The floating terminal has no worktree row; skip it when empty so the prune-nothing guard holds.
  if (live.size > 0) {
    live.add(FLOATING_TERMINAL_WORKTREE_ID)
  }
  return {
    liveWorktreeIds: live,
    localRepoPaths: localOnlyRepoPaths(store, others.repoIds),
    referencedSessionIds
  }

  function referencedSessionIds(
    candidates: readonly { sessionId: string; worktreeId: string }[]
  ): Set<string> {
    const sessions = store.getWorkspaceSessionHostIds().map((id) => store.getWorkspaceSession(id))
    const collector = createWorktreeOwnerCandidateCollector(
      new Set(candidates.map((candidate) => candidate.worktreeId))
    )
    for (const session of sessions) {
      addWorkspaceSessionWorktreeOwners(session, collector)
    }
    const found = new Set<string>()
    const wanted = new Set<string>()
    for (const { sessionId, worktreeId } of candidates) {
      if (collector.owners.has(worktreeId)) {
        found.add(sessionId)
      } else {
        wanted.add(sessionId)
      }
    }
    // Any field may hold a pane's session id (tabs, layouts, sleep rows).
    collectMatchingStrings(sessions, wanted, found)
    return found
  }
}

function collectMatchingStrings(root: object, wanted: Set<string>, found: Set<string>): void {
  const stack = [root]
  while (stack.length > 0 && wanted.size > 0) {
    const value = stack.pop()
    if (!value) {
      break
    }
    for (const key of Object.keys(value)) {
      if (wanted.delete(key)) {
        found.add(key)
      }
      const child: unknown = Reflect.get(value, key)
      if (typeof child === 'string' && wanted.delete(child)) {
        found.add(child)
      } else if (child && typeof child === 'object') {
        stack.push(child)
      }
    }
  }
}

/** A local stat can only prove a worktree gone for repos this machine alone hosts. */
function localOnlyRepoPaths(
  store: Pick<Store, 'getRepos'>,
  otherProfileRepoIds: ReadonlySet<string>
): Map<string, string> {
  const paths = new Map<string, string>()
  const remote = new Set(otherProfileRepoIds)
  for (const repo of store.getRepos()) {
    if (isRepoOnCatalogHost(repo)) {
      paths.set(repo.id, repo.path)
    } else {
      remote.add(repo.id)
    }
  }
  for (const id of remote) {
    paths.delete(id)
  }
  return paths
}
