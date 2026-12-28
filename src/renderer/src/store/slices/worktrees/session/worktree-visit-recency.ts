import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { linkRecordWrite } from '../../../record-transitions/keyed-record-transitions'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getWorktreeIdFromVisitKey,
  getWorktreeVisitKey,
  getWorktreeVisitTimestamp
} from '@/lib/workspace/activation/worktree-visit-recency'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

export function createMarkWorktreeVisited(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['markWorktreeVisited'] {
  return (worktreeId, visitedAt, executionHostId) => {
    set((s) => {
      const lastVisitedAtByWorktreeId = stampWorktreeVisit(
        s,
        worktreeId,
        visitedAt,
        executionHostId
      )
      return lastVisitedAtByWorktreeId === s.lastVisitedAtByWorktreeId
        ? s
        : { lastVisitedAtByWorktreeId }
    })
  }
}

type WorktreeVisitStampState = Pick<
  AppState,
  | 'lastVisitedAtByWorktreeId'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'getKnownWorktreeById'
>

/** Returns the visit map with `worktreeId` stamped, or the same map when the stamp would not advance. */
export function stampWorktreeVisit(
  s: WorktreeVisitStampState,
  worktreeId: string,
  visitedAt?: number,
  executionHostId?: ExecutionHostId
): AppState['lastVisitedAtByWorktreeId'] {
  if (isPersonWorkspaceKey(worktreeId)) {
    return s.lastVisitedAtByWorktreeId
  }
  // Cmd+J needs user-focus recency independent of PTY activity; racing CLI/IPC timestamps must not regress.
  const now = visitedAt ?? Date.now()
  const ownerHostId =
    executionHostId ??
    (s.activeWorktreeId === worktreeId ? s.activeWorkspaceExecutionHostId : undefined) ??
    s.getKnownWorktreeById(worktreeId, executionHostId)?.hostId
  const prev =
    getWorktreeVisitTimestamp(s.lastVisitedAtByWorktreeId, {
      id: worktreeId,
      hostId: ownerHostId
    }) ?? 0
  if (!(now > prev)) {
    return s.lastVisitedAtByWorktreeId
  }
  const visitKey = getWorktreeVisitKey(worktreeId, ownerHostId)
  return linkRecordWrite(
    { ...s.lastVisitedAtByWorktreeId, [visitKey]: now },
    s.lastVisitedAtByWorktreeId,
    [visitKey]
  )
}

export function createPruneLastVisitedTimestamps(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['pruneLastVisitedTimestamps'] {
  const prune = () => {
    set((s) => {
      // Prune only hydrated repo entries; global pruning would erase disconnected SSH recency before its rows load.
      const validIdsByRepo = new Map<string, Set<string>>()
      const validWorktreeIds = new Set<string>()
      const validVisitKeys = new Set<string>()
      const keptIds = new Set<string>()
      const addValidWorktree = (worktree: { id: string; hostId?: ExecutionHostId }): void => {
        validWorktreeIds.add(worktree.id)
        validVisitKeys.add(getWorktreeVisitKey(worktree.id, worktree.hostId))
      }
      for (const [repoId, list] of Object.entries(selectWorktreesByRepo(s))) {
        // An empty list is the not-yet-hydrated shape, not an authoritative "no worktrees".
        if (selectDetectedWorktreesByRepo(s)[repoId] || list.length === 0) {
          continue
        }
        validIdsByRepo.set(repoId, new Set(list.map((worktree) => worktree.id)))
        list.forEach(addValidWorktree)
      }
      for (const [repoId, result] of Object.entries(selectDetectedWorktreesByRepo(s))) {
        if (result.authoritative) {
          validIdsByRepo.set(repoId, new Set(result.worktrees.map((worktree) => worktree.id)))
          result.worktrees.forEach(addValidWorktree)
          result.keptWorktreeIds?.forEach((id) => keptIds.add(id))
        }
      }
      let changed = false
      const next: Record<string, number> = {}
      for (const [key, ts] of Object.entries(s.lastVisitedAtByWorktreeId)) {
        const id = getWorktreeIdFromVisitKey(key)
        const repoId = getRepoIdFromWorktreeId(id)
        const repoIds = validIdsByRepo.get(repoId)
        if (!repoIds || keptIds.has(id)) {
          // Repo not yet hydrated (e.g. SSH not connected). Keep the entry.
          next[key] = ts
          continue
        }
        // Legacy bare keys remain valid when any host still publishes the id;
        // qualified keys must match the exact host-qualified row.
        if (getWorktreeIdFromVisitKey(key) === key ? repoIds.has(id) : validVisitKeys.has(key)) {
          next[key] = ts
        } else {
          changed = true
        }
      }
      // Default-tab admission is a write-once guard: drop it only when no list still shows the id,
      // since a just-created worktree or a restored placeholder can be missing from the scan.
      const listedIds = new Set<string>()
      for (const list of Object.values(selectWorktreesByRepo(s))) {
        list.forEach((worktree) => listedIds.add(worktree.id))
      }
      for (const result of Object.values(selectDetectedWorktreesByRepo(s))) {
        result.worktrees.forEach((worktree) => listedIds.add(worktree.id))
      }
      let defaultsChanged = false
      const nextDefaults: Record<string, true> = {}
      for (const [key, applied] of Object.entries(s.defaultTerminalTabsAppliedByWorktreeId ?? {})) {
        const scope = parseWorkspaceKey(key)
        const id = scope?.type === 'worktree' ? scope.worktreeId : key
        const repoIds =
          scope?.type === 'folder' ? undefined : validIdsByRepo.get(getRepoIdFromWorktreeId(id))
        if (repoIds && !repoIds.has(id) && !listedIds.has(id) && !keptIds.has(id)) {
          defaultsChanged = true
        } else {
          nextDefaults[key] = applied
        }
      }
      const patch: {
        defaultTerminalTabsAppliedByWorktreeId?: Record<string, true>
        lastVisitedAtByWorktreeId?: Record<string, number>
        activeWorktreeId?: null
        activeWorkspaceKey?: null
        activeWorkspaceExecutionHostId?: null
      } = {}
      if (changed) {
        patch.lastVisitedAtByWorktreeId = next
      }
      if (defaultsChanged) {
        patch.defaultTerminalTabsAppliedByWorktreeId = nextDefaults
      }
      // Web localStorage lacks main’s stale-pointer GC; clear active worktrees only after their repo proves them gone or phantom workspaces survive.
      const activeId = s.activeWorktreeId
      if (activeId) {
        const activeRepoWorktreeIds = validIdsByRepo.get(getRepoIdFromWorktreeId(activeId))
        // A worktree created during startup is listed but absent from the earlier scan; keep it selected.
        if (
          activeRepoWorktreeIds &&
          !activeRepoWorktreeIds.has(activeId) &&
          !listedIds.has(activeId)
        ) {
          patch.activeWorktreeId = null
          // Clear only this stale worktree’s derived/legacy key; folder and other live keys must survive.
          if (
            s.activeWorkspaceKey === worktreeWorkspaceKey(activeId) ||
            s.activeWorkspaceKey === activeId
          ) {
            patch.activeWorkspaceKey = null
          }
          patch.activeWorkspaceExecutionHostId = null
        }
      }
      return Object.keys(patch).length > 0 ? patch : s
    })
  }
  return () => runAsAutomaticDeselection(prune)
}

export function createSeedActiveWorktreeLastVisitedIfMissing(
  set: AppStoreSet,
  _get: AppStoreGet
): WorktreeSlice['seedActiveWorktreeLastVisitedIfMissing'] {
  return () => {
    set((s) => {
      const id = s.activeWorktreeId
      if (!id || isPersonWorkspaceKey(id)) {
        return s
      }
      const hostId = s.activeWorkspaceExecutionHostId ?? s.getKnownWorktreeById(id)?.hostId
      const key = getWorktreeVisitKey(id, hostId)
      if (getWorktreeVisitTimestamp(s.lastVisitedAtByWorktreeId, { id, hostId }) != null) {
        return s
      }
      return {
        lastVisitedAtByWorktreeId: linkRecordWrite(
          {
            ...s.lastVisitedAtByWorktreeId,
            [key]: Date.now()
          },
          s.lastVisitedAtByWorktreeId,
          [key]
        )
      }
    })
  }
}
