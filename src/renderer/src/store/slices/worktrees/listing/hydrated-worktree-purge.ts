import { runAsAutomaticDeselection } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getRepoIdFromWorktreeId,
  repoCatalogCoversWorktree
} from '../../../../../../shared/worktree/id'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { hasLiveRepoCatalogApplied } from '../../../repos/saved-host-catalog-rows'
import { findWslMovedProjectForWorkspace } from '../../../repos/wsl-moved-projects'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import type { WorktreeRefreshResult } from './worktree-refresh-result'
import { strandMissingWorkspaceTexts } from '../teardown/missing-workspace-unsaved-texts'
import { flushPurgedWorkspaceEdits } from '../teardown/removed-workspace-unsaved-files'
import {
  getPerWorktreeRecords,
  HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS
} from '../teardown/per-worktree-state-maps'
import {
  filterOwnWorkspaceKeys,
  isOwnWorkspaceKey,
  ownWorkspaceKeys
} from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppStoreGet, AppStoreSet } from '../../../types'

// Why skip, not abort like the runtime-owner guard: every repo is listed by now, so no listing will ever cover this owner; keep only its rows.
function hasUncoveredContestedOwner(
  contestedPrimaryHostBySessionKey:
    | Readonly<Record<string, ReturnType<typeof getRepoExecutionHostId>>>
    | undefined,
  worktreeId: string,
  coveredOwners: ReadonlySet<string>
): boolean {
  const hostId =
    contestedPrimaryHostBySessionKey?.[worktreeId] ??
    contestedPrimaryHostBySessionKey?.[worktreeWorkspaceKey(worktreeId)]
  if (!hostId || hostId === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  return !coveredOwners.has(worktreeCatalogVersionKey(getRepoIdFromWorktreeId(worktreeId), hostId))
}

/** Null while a restored project's host has not listed live, so its absence means nothing yet. */
function repoIdsTheirHostsStoppedListing(
  get: AppStoreGet,
  coveredOwners: ReadonlySet<string>
): ReadonlySet<string> | null {
  const unlistedRepoIds = new Set<string>()
  for (const [key, hostId] of Object.entries(
    get().restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  )) {
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'folder') {
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    if (coveredOwners.has(worktreeCatalogVersionKey(repoId, hostId))) {
      continue
    }
    if (!hasLiveRepoCatalogApplied(get, hostId)) {
      return null
    }
    // Why skip, not abort: no listing will ever cover a project its host stopped listing. Its state stays; the list may be a teammate's.
    unlistedRepoIds.add(repoId)
  }
  return unlistedRepoIds
}

export function purgeHydratedWorktrees(
  set: AppStoreSet,
  get: AppStoreGet,
  results: readonly WorktreeRefreshResult[]
): void {
  const state = get()
  if (
    state.workspaceSessionReady === false ||
    state.hydrationSucceeded === false ||
    results.length === 0
  ) {
    return
  }
  const coveredOwners = new Set<string>()
  const keptIds = new Set<string>()
  let hasAnyDetectedWorktree = false
  for (const { repoId, hostId, refresh } of results) {
    if (
      !refresh?.result.authoritative ||
      worktreeListingRefusal(state, refresh, repoId, hostId, false) !== null
    ) {
      return
    }
    coveredOwners.add(worktreeCatalogVersionKey(repoId, hostId))
    hasAnyDetectedWorktree ||= refresh.result.worktrees.length > 0
    refresh.result.keptWorktreeIds?.forEach((id) => keptIds.add(id))
  }
  if (
    !hasAnyDetectedWorktree ||
    state.repos.some(
      (repo) => !coveredOwners.has(worktreeCatalogVersionKey(repo.id, getRepoExecutionHostId(repo)))
    )
  ) {
    return
  }
  const unlistedRepoIds = repoIdsTheirHostsStoppedListing(get, coveredOwners)
  if (!unlistedRepoIds) {
    return
  }
  const validIds = new Set<string>([FLOATING_TERMINAL_WORKTREE_ID, ...keptIds])
  for (const workspace of selectFolderWorkspaces(state) ?? []) {
    validIds.add(folderWorkspaceKey(workspace.id))
  }
  for (const key of Object.keys(state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {})) {
    if (parseWorkspaceKey(key)?.type === 'folder') {
      validIds.add(key)
    }
  }
  const hasWslMovedProjects = (state.wslMovedProjects ?? []).length > 0
  // Why: hydration kept only a moved project's chats, which stay on this computer.
  if (hasWslMovedProjects) {
    for (const key of Object.keys(state.unifiedTabsByWorktree ?? {})) {
      if (findWslMovedProjectForWorkspace(state, key)) {
        validIds.add(key)
      }
    }
  }
  for (const result of Object.values(selectDetectedWorktreesByRepo(state))) {
    if (!result.authoritative) {
      continue
    }
    for (const worktree of result.worktrees) {
      validIds.add(worktree.id)
    }
  }
  // Protect any worktree with an uncovered remote host entry across all bare-keyed maps too.
  for (const mapKey of HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS) {
    const map: Readonly<Record<string, unknown>> | undefined = state[mapKey]
    if (!map) {
      continue
    }
    for (const rawKey of ownWorkspaceKeys(map)) {
      if (!isWorktreeHostIdentity(rawKey)) {
        continue
      }
      const bareId = getWorktreeIdFromHostIdentity(rawKey)
      if (!isOwnWorkspaceKey(bareId)) {
        continue
      }
      const hostId = getExecutionHostIdFromWorktreeHostIdentity(rawKey)
      if (
        hostId &&
        hostId !== LOCAL_EXECUTION_HOST_ID &&
        parseWorkspaceKey(bareId)?.type !== 'folder' &&
        !coveredOwners.has(worktreeCatalogVersionKey(getRepoIdFromWorktreeId(bareId), hostId))
      ) {
        validIds.add(bareId)
      }
    }
  }
  const folderReposById = Map.groupBy(state.repos.filter(isFolderRepo), (repo) => repo.id)
  const staleIds = new Set<string>()
  const addStaleCandidate = (key: string): void => {
    if (validIds.has(key)) {
      return
    }
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'folder') {
      staleIds.add(key)
      return
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    const sessionHost = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[key]
    // Worktrees at other paths can be hidden by a kind change while their saved sessions still exist.
    const outsideFolderCatalog = folderReposById
      .get(getRepoIdFromWorktreeId(worktreeId))
      ?.some(
        (repo) =>
          (!sessionHost || getRepoExecutionHostId(repo) === sessionHost) &&
          !repoCatalogCoversWorktree(repo, worktreeId)
      )
    if (
      validIds.has(worktreeId) ||
      unlistedRepoIds.has(getRepoIdFromWorktreeId(worktreeId)) ||
      outsideFolderCatalog ||
      // Why: a WSL-moved project may keep its chats under the `worktree:` alias.
      validIds.has(worktreeWorkspaceKey(worktreeId)) ||
      (hasWslMovedProjects && findWslMovedProjectForWorkspace(state, worktreeId) != null) ||
      hasUncoveredContestedOwner(state.contestedPrimaryHostBySessionKey, worktreeId, coveredOwners)
    ) {
      return
    }
    staleIds.add(worktreeId)
    // Why both: map purges match exact keys, so a `worktree:` alias would outlive its bare id.
    staleIds.add(key)
  }
  for (const map of getPerWorktreeRecords(state)) {
    if (!map) {
      continue
    }
    // A viewed teammate's workspace is theirs; this window never purges it.
    for (const id of ownWorkspaceKeys(map)) {
      addStaleCandidate(id)
    }
  }
  for (const mapKey of HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS) {
    const map: Readonly<Record<string, unknown>> | undefined = state[mapKey]
    if (!map) {
      continue
    }
    for (const rawKey of ownWorkspaceKeys(map)) {
      if (isWorktreeHostIdentity(rawKey)) {
        const bareId = getWorktreeIdFromHostIdentity(rawKey)
        if (!isOwnWorkspaceKey(bareId)) {
          continue
        }
        addStaleCandidate(bareId)
      } else {
        addStaleCandidate(rawKey)
      }
    }
  }
  if (state.everActivatedWorktreeIds) {
    for (const id of filterOwnWorkspaceKeys(state.everActivatedWorktreeIds)) {
      addStaleCandidate(id)
    }
  }
  const stale = [...staleIds]
  if (stale.length > 0) {
    console.warn(
      `[worktree-purge] ${state.hasHydratedWorktreePurge ? 'post-listing' : 'hydration-time'} purge removing stale state for ${stale.length} worktree(s):`,
      stale
    )
    flushPurgedWorkspaceEdits(
      get(),
      stale.map((id) => ({ id }))
    )
    set((s) => strandMissingWorkspaceTexts(s, stale))
    runAsAutomaticDeselection(() => get().purgeWorktreeTerminalState(stale))
  }
  if (!state.hasHydratedWorktreePurge) {
    set({ hasHydratedWorktreePurge: true })
  }
}
