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
  getRepoIdFromWorktreeId,
  repoCatalogCoversWorktree
} from '../../../../../../shared/worktree/id'
import { localDirectoryExactKey } from '../../../../../../shared/worktree/local-directory-identity'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { worktreeHostMatchOptions, worktreeMatchesHost } from './worktree-host-ownership'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { findWslMovedProjectForWorkspace } from '../../../repos/wsl-moved-projects'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import type { WorktreeRefreshResult } from './worktree-refresh-result'
import type { WorktreeSliceGet, WorktreeSliceSet } from './worktree-slice-types'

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

export function purgeHydratedWorktrees(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  results: readonly WorktreeRefreshResult[]
): void {
  const state = get()
  if (
    state.hasHydratedWorktreePurge ||
    state.workspaceSessionReady === false ||
    state.hydrationSucceeded === false ||
    results.length === 0
  ) {
    return
  }
  const coveredOwners = new Set<string>()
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
  }
  if (
    !hasAnyDetectedWorktree ||
    state.repos.some(
      (repo) => !coveredOwners.has(worktreeCatalogVersionKey(repo.id, getRepoExecutionHostId(repo)))
    )
  ) {
    return
  }
  for (const [key, hostId] of Object.entries(
    state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  )) {
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'folder') {
      continue
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : key
    if (
      !coveredOwners.has(worktreeCatalogVersionKey(getRepoIdFromWorktreeId(worktreeId), hostId))
    ) {
      return
    }
  }
  const validIds = new Set<string>([FLOATING_TERMINAL_WORKTREE_ID])
  for (const workspace of selectFolderWorkspaces(state) ?? []) {
    validIds.add(folderWorkspaceKey(workspace.id))
  }
  for (const key of Object.keys(state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {})) {
    if (parseWorkspaceKey(key)?.type === 'folder') {
      validIds.add(key)
    }
  }
  // Why: hydration kept only a moved project's chats, which stay on this computer.
  if ((state.wslMovedProjects ?? []).length > 0) {
    for (const key of Object.keys(state.unifiedTabsByWorktree)) {
      if (findWslMovedProjectForWorkspace(state, key)) {
        validIds.add(key)
      }
    }
  }
  const localAuthoritativeWorktreeIds: string[] = []
  for (const [repoId, result] of Object.entries(selectDetectedWorktreesByRepo(state))) {
    if (!result.authoritative) {
      continue
    }
    const localMatchOptions = worktreeHostMatchOptions(state, repoId, LOCAL_EXECUTION_HOST_ID)
    for (const worktree of result.worktrees) {
      validIds.add(worktree.id)
      if (worktreeMatchesHost(worktree, LOCAL_EXECUTION_HOST_ID, localMatchOptions)) {
        localAuthoritativeWorktreeIds.push(worktree.id)
      }
    }
  }
  const folderReposById = Map.groupBy(state.repos.filter(isFolderRepo), (repo) => repo.id)
  // Lazily built from the local host's own authoritative listing (even if a paired host shares the same canonical ID): confirmed local aliases must not trigger purgeWorktreeTerminalState (which deletes commit drafts).
  let validExactDirectoryKeys: Set<string> | null = null
  const isConfirmedValidAlias = (worktreeId: string): boolean => {
    const platform = getRendererAppPlatform()
    if (!validExactDirectoryKeys) {
      validExactDirectoryKeys = new Set<string>()
      for (const id of localAuthoritativeWorktreeIds) {
        validExactDirectoryKeys.add(localDirectoryExactKey(id, platform))
      }
    }
    return validExactDirectoryKeys.has(localDirectoryExactKey(worktreeId, platform))
  }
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
      outsideFolderCatalog ||
      // Why: a WSL-moved project may keep its chats under the `worktree:` alias.
      validIds.has(worktreeWorkspaceKey(worktreeId)) ||
      hasUncoveredContestedOwner(
        state.contestedPrimaryHostBySessionKey,
        worktreeId,
        coveredOwners
      ) ||
      isConfirmedValidAlias(worktreeId)
    ) {
      return
    }
    staleIds.add(worktreeId)
    // Why both: map purges match exact keys, so a `worktree:` alias would outlive its bare id.
    staleIds.add(key)
  }
  const hydratedWorktreeMaps: readonly (Record<string, unknown> | undefined)[] = [
    state.tabsByWorktree,
    state.unifiedTabsByWorktree,
    state.activeTabTypeByWorktree,
    state.groupsByWorktree,
    state.layoutByWorktree,
    state.activeGroupIdByWorktree,
    state.tabBarOrderByWorktree,
    state.browserTabsByWorktree,
    state.activeTabIdByWorktree,
    state.activeFileIdByWorktree,
    state.activeBrowserTabIdByWorktree,
    state.contestedPrimaryHostBySessionKey
  ]
  for (const map of hydratedWorktreeMaps) {
    if (!map) {
      continue
    }
    for (const id of Object.keys(map)) {
      addStaleCandidate(id)
    }
  }
  const stale = [...staleIds]
  if (stale.length > 0) {
    console.warn(
      `[worktree-purge] hydration-time purge removing stale state for ${stale.length} worktree(s):`,
      stale
    )
    runAsAutomaticDeselection(() => get().purgeWorktreeTerminalState(stale))
  }
  set({ hasHydratedWorktreePurge: true })
}
