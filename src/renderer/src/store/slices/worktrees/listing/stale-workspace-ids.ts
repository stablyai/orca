import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import { isEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId, repoCatalogCoversWorktree } from '#shared/worktree/id'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  filterOwnWorkspaceKeys,
  isOwnWorkspaceKey,
  ownWorkspaceEntries,
  ownWorkspaceKeys
} from '@/lib/workspace/ownership/own-workspace-entries'
import { findWslMovedProjectForWorkspace } from '../../../repos/wsl-moved-projects'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import {
  getPerWorktreeRecords,
  HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS
} from '../teardown/per-worktree-state-maps'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'

/** What a complete round of worktree listings proved about the projects on every host. */
type WorktreeListingCoverage = {
  /** Project and host pairs that were listed, as `worktreeCatalogVersionKey`. */
  coveredOwners: ReadonlySet<string>
  /** Worktrees a listing could not see but asked to keep. */
  keptIds: ReadonlySet<string>
  /** Projects their host no longer lists, so no listing can ever speak for their worktrees. */
  unlistedRepoIds: ReadonlySet<string>
}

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

/** The workspaces named in records that may prefix a key with its host. A viewed teammate's are left out. */
function hostQualifiedWorkspaces(
  state: AppState
): { workspaceId: string; hostId?: ExecutionHostId }[] {
  return HOST_QUALIFIED_PER_WORKTREE_RECORD_KEYS.flatMap((field) => {
    const record: Readonly<Record<string, unknown>> | undefined = state[field]
    return ownWorkspaceKeys(record ?? {})
      .map((key) =>
        isWorktreeHostIdentity(key)
          ? {
              workspaceId: getWorktreeIdFromHostIdentity(key),
              hostId: getExecutionHostIdFromWorktreeHostIdentity(key)
            }
          : { workspaceId: key }
      )
      .filter(({ workspaceId }) => isOwnWorkspaceKey(workspaceId))
  })
}

function protectedWorkspaceIds(
  state: AppState,
  { coveredOwners, keptIds }: WorktreeListingCoverage
): ReadonlySet<string> {
  const ids = new Set<string>([FLOATING_TERMINAL_WORKTREE_ID, PINNED_WEBSITES_OWNER_ID, ...keptIds])
  for (const [key, tabs] of ownWorkspaceEntries(state.tabsByWorktree ?? {})) {
    if (isEphemeralSetupTerminalWorktreeId(key) && tabs.length > 0) {
      ids.add(key)
    }
  }
  for (const workspace of selectFolderWorkspaces(state) ?? []) {
    ids.add(folderWorkspaceKey(workspace.id))
  }
  for (const key of Object.keys(state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {})) {
    if (parseWorkspaceKey(key)?.type === 'folder') {
      ids.add(key)
    }
  }
  // Why: hydration kept only a moved project's chats, which stay on this computer.
  if ((state.wslMovedProjects ?? []).length > 0) {
    for (const key of Object.keys(state.unifiedTabsByWorktree ?? {})) {
      if (findWslMovedProjectForWorkspace(state, key)) {
        ids.add(key)
      }
    }
  }
  for (const result of Object.values(selectDetectedWorktreesByRepo(state))) {
    if (result.authoritative) {
      result.worktrees.forEach((worktree) => ids.add(worktree.id))
    }
  }
  // Protect any worktree with an uncovered remote host entry across all bare-keyed maps too.
  for (const { workspaceId, hostId } of hostQualifiedWorkspaces(state)) {
    if (
      hostId &&
      hostId !== LOCAL_EXECUTION_HOST_ID &&
      parseWorkspaceKey(workspaceId)?.type !== 'folder' &&
      !coveredOwners.has(worktreeCatalogVersionKey(getRepoIdFromWorktreeId(workspaceId), hostId))
    ) {
      ids.add(workspaceId)
    }
  }
  return ids
}

/** Workspaces this window still keeps state for although the listings prove that they are gone. */
export function findStaleWorkspaceIds(
  state: AppState,
  coverage: WorktreeListingCoverage
): string[] {
  const { coveredOwners, unlistedRepoIds } = coverage
  const protectedIds = protectedWorkspaceIds(state, coverage)
  const hasWslMovedProjects = (state.wslMovedProjects ?? []).length > 0
  const folderReposById = Map.groupBy(state.repos.filter(isFolderRepo), (repo) => repo.id)
  const staleIds = new Set<string>()
  const addIfStale = (key: string): void => {
    if (protectedIds.has(key)) {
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
      protectedIds.has(worktreeId) ||
      unlistedRepoIds.has(getRepoIdFromWorktreeId(worktreeId)) ||
      outsideFolderCatalog ||
      // Why: a WSL-moved project may keep its chats under the `worktree:` alias.
      protectedIds.has(worktreeWorkspaceKey(worktreeId)) ||
      (hasWslMovedProjects && findWslMovedProjectForWorkspace(state, worktreeId) != null) ||
      hasUncoveredContestedOwner(state.contestedPrimaryHostBySessionKey, worktreeId, coveredOwners)
    ) {
      return
    }
    staleIds.add(worktreeId)
    // Why both: map purges match exact keys, so a `worktree:` alias would outlive its bare id.
    staleIds.add(key)
  }
  for (const record of getPerWorktreeRecords(state)) {
    // A viewed teammate's workspace is theirs; this window never purges it.
    ownWorkspaceKeys(record ?? {}).forEach(addIfStale)
  }
  hostQualifiedWorkspaces(state).forEach(({ workspaceId }) => addIfStale(workspaceId))
  for (const id of filterOwnWorkspaceKeys(state.everActivatedWorktreeIds ?? [])) {
    addIfStale(id)
  }
  return [...staleIds]
}
