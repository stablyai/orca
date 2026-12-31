import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreesById
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { isHome } from '../../../../../../shared/bots/workspaces/bot-homes'
import {
  getWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { findFolderWorkspaceRecord } from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getProjectGroupSubtreeIds } from '../../../../../../shared/project/groups/project-groups'
import { getFolderSourceRepos } from '../../../../../../shared/folder-workspaces/folder-workspace-source-repos'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { lineageStoreKeyOfRow } from '../../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { AppState } from '../../../types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ActiveWorkspaceSelection, CreatedWorktreeResult } from './worktree-create-payload'

export type CreateAttemptOutcome = {
  result: CreatedWorktreeResult
  /** The host had no such parent, so this attempt was retried unattached. */
  droppedParent: boolean
}

export type WorktreeCreateParentPick = {
  /** Workspace the create attaches to. Undefined once a stale pick is dropped. */
  parentWorkspace?: WorkspaceKey
  /** Set only for an accepted user pick, whose lineage row must come back from the host. */
  pickedParentWorktreeId?: string
  /** A picked parent on another machine (by host identity); its own store names it before create. */
  crossStoreParentRow?: Worktree
  /** The parent is the active folder workspace, not a pick: a host that can't nest across machines creates unnested. */
  crossStoreParentIsActiveFolder?: true
  /** Label for the drop warning; null when the parent record is already gone, '' when it has no name. */
  pickedDisplayName: string | null
  /** The pick no longer qualifies, so the create runs unattached. */
  staleBeforeCreate: boolean
}

/** True when the create landed without the nesting the caller asked for. */
export function lostRequestedParent(
  outcome: CreateAttemptOutcome,
  parent: WorktreeCreateParentPick,
  target: RuntimeClientTarget
): boolean {
  if (outcome.droppedParent) {
    return true
  }
  if (parent.crossStoreParentRow) {
    return !outcome.result.crossStoreLineage
  }
  if (parent.pickedParentWorktreeId) {
    return !outcome.result.lineage
  }
  // Why local-only: older hosts predate the top-level workspace lineage field, so its absence
  // over RPC would warn about a nesting that actually landed.
  return (
    target.kind === 'local' && Boolean(parent.parentWorkspace) && !outcome.result.workspaceLineage
  )
}

/** Resolves the composer pick against the current store, falling back to the active folder scope. */
export function resolveWorktreeCreateParent(
  state: AppState,
  requestedParentWorktreeId: string | undefined,
  executionHostId: ExecutionHostId,
  repoId: string,
  activeWorkspace: ActiveWorkspaceSelection = state
): WorktreeCreateParentPick {
  const isOnCreationHost = (candidate: Worktree): boolean => {
    const repo = resolveReviewRepository(state.repos, candidate)
    return Boolean(repo && getRepoExecutionHostId(repo) === executionHostId)
  }
  let picked: Worktree | undefined
  if (requestedParentWorktreeId && isWorktreeHostIdentity(requestedParentWorktreeId)) {
    const row = getIndexedAllWorktrees(selectWorktreesByRepo(state)).find(
      (candidate) => getWorktreeHostIdentity(candidate) === requestedParentWorktreeId
    )
    // The pick outlives a destination change; a parent now on the creation host is an ordinary one.
    if (row && !row.isArchived && !isWorktreeRetiredByRemoval(row) && !isOnCreationHost(row)) {
      return {
        crossStoreParentRow: row,
        pickedParentWorktreeId: row.id,
        pickedDisplayName: resolveWorktreeDisplayName(row).trim(),
        staleBeforeCreate: false
      }
    }
    if (!row || row.isArchived || isWorktreeRetiredByRemoval(row)) {
      return {
        pickedDisplayName: row ? resolveWorktreeDisplayName(row).trim() : null,
        staleBeforeCreate: true
      }
    }
    picked = row
  } else if (requestedParentWorktreeId) {
    picked = getIndexedWorktreesById(selectWorktreesByRepo(state), requestedParentWorktreeId).find(
      isOnCreationHost
    )
  }
  const pickedDisplayName = picked ? resolveWorktreeDisplayName(picked).trim() : null
  if (picked && isWorktreeRetiredByRemoval(picked)) {
    return { pickedDisplayName, staleBeforeCreate: true }
  }
  const usable = picked && !picked.isArchived ? picked.id : undefined
  if (usable) {
    return {
      parentWorkspace: worktreeWorkspaceKey(usable),
      pickedParentWorktreeId: usable,
      pickedDisplayName,
      staleBeforeCreate: false
    }
  }
  const activeScope = parseWorkspaceKey(activeWorkspace.activeWorkspaceKey ?? '')
  const activeFolder =
    activeScope?.type === 'folder'
      ? findFolderWorkspaceRecord(
          selectFolderWorkspaces(state) ?? [],
          activeScope.folderWorkspaceId,
          activeWorkspace.activeWorkspaceExecutionHostId ?? undefined
        )
      : undefined
  // A bot's or group's home parents only its own workers' workspaces, never one made while it is open.
  if (
    activeScope?.type === 'folder' &&
    isActiveHome(
      activeFolder,
      activeScope.folderWorkspaceId,
      activeWorkspace.activeWorkspaceExecutionHostId ?? undefined
    )
  ) {
    return { pickedDisplayName, staleBeforeCreate: Boolean(requestedParentWorktreeId) }
  }
  // Another project's create must not nest under whatever folder happens to be open.
  if (
    activeScope?.type === 'folder' &&
    !folderGroupHoldsRepo(state, activeFolder, repoId, executionHostId)
  ) {
    return { pickedDisplayName, staleBeforeCreate: Boolean(requestedParentWorktreeId) }
  }
  const activeFolderRow = activeFolder ? getFolderWorkspaceWorktree(activeFolder) : undefined
  const childStore = lineageStoreKeyOfRow({ id: '', hostId: executionHostId })
  const folderStore = activeFolderRow ? lineageStoreKeyOfRow(activeFolderRow) : undefined
  if (
    activeFolder &&
    activeFolderRow &&
    !requestedParentWorktreeId &&
    childStore !== undefined &&
    folderStore !== undefined &&
    childStore !== folderStore
  ) {
    return {
      crossStoreParentRow: activeFolderRow,
      crossStoreParentIsActiveFolder: true,
      pickedDisplayName: activeFolder.name.trim(),
      staleBeforeCreate: false
    }
  }
  return {
    parentWorkspace:
      activeScope?.type === 'folder'
        ? folderWorkspaceKey(activeScope.folderWorkspaceId)
        : undefined,
    pickedDisplayName,
    staleBeforeCreate: Boolean(requestedParentWorktreeId)
  }
}

/** Whether the active folder is a bot's or group's home. Fails closed when its record isn't loaded:
 * an owner naming that folder on the active host, or on any host when none is known, still counts. */
function isActiveHome(
  activeFolder: FolderWorkspace | undefined,
  folderWorkspaceId: string,
  activeHostId: ExecutionHostId | undefined
): boolean {
  const owners = [...readBots(), ...readBotGroups()]
  if (activeFolder) {
    return isHome(activeFolder, owners)
  }
  if (activeHostId) {
    return isHome({ id: folderWorkspaceId, executionHostId: activeHostId }, owners)
  }
  return owners.some((owner) => owner.folderWorkspaceId === folderWorkspaceId)
}

/** Group members nest from any host: a paired host's copy of a project joins the user's group. */
function folderGroupHoldsRepo(
  state: AppState,
  folder: FolderWorkspace | undefined,
  repoId: string,
  executionHostId: ExecutionHostId
): boolean {
  const repo = state.repos.find(
    (candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === executionHostId
  )
  const group = folder
    ? findIndexedProjectGroupOwner(
        state.projectGroups,
        folder.projectGroupId,
        folder.executionHostId ?? undefined
      )
    : null
  if (!repo || !group) {
    return false
  }
  return (
    (typeof repo.projectGroupId === 'string' &&
      getProjectGroupSubtreeIds(state.projectGroups, group.id).has(repo.projectGroupId)) ||
    getFolderSourceRepos([repo], state.projectGroups, group).length > 0
  )
}

/** Resolve label only for warnings; missing labels must never fail an already successful create. */
function parentLabel(state: AppState, parent: WorktreeCreateParentPick): string | null {
  // Why not truthiness: a picked-but-unnamed worktree must warn unnamed, not name the active folder.
  if (parent.pickedDisplayName !== null) {
    return parent.pickedDisplayName || null
  }
  const scope = parent.parentWorkspace ? parseWorkspaceKey(parent.parentWorkspace) : null
  if (scope?.type !== 'folder') {
    return null
  }
  const workspace = selectFolderWorkspaces(state)?.find(
    (candidate) => candidate.id === scope.folderWorkspaceId
  )
  return workspace?.name.trim() || null
}

export function notifyWorktreeParentDropped(
  state: AppState,
  parent: WorktreeCreateParentPick,
  reason?: string
): void {
  const parentDisplayName = parentLabel(state, parent)
  toast.warning(
    parentDisplayName
      ? translate(
          'auto.store.slices.worktrees.createdWithoutParentNesting',
          'Created without nesting under "{{value0}}"',
          { value0: parentDisplayName }
        )
      : translate(
          'auto.store.slices.worktrees.createdWithoutParentNestingUnnamed',
          'Created without nesting under the selected parent'
        ),
    {
      description:
        reason ??
        translate(
          'auto.store.slices.worktrees.createdWithoutParentNestingDetail',
          'The parent workspace was no longer available. You can set it from the workspace menu.'
        )
    }
  )
}
