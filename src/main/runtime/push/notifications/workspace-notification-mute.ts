// Apply this host's persisted sidebar filters to phone pushes, never the shared unread dot or paired-client settings.
// Main lacks renderer tab state, so sleeping stays renderer-owned; host-local rows need no paired-device ownership map.
// Missing UI/workspace state and hidden parents with shown lineage children fail open.
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo, Worktree } from '../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isDefaultBranchWorkspace,
  isHiddenByWorkspaceKindSwitch,
  type WorkspaceKindSwitches
} from '../../../../shared/worktree/visibility/workspace-kinds'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../shared/workspace-view/workspace-creator-visibility'
import type { NotificationSettings } from '../../../../shared/notifications/notification-settings-types'
import {
  showsProjectChats,
  type ProjectTreeSettings
} from '../../../../shared/sidebar-list/project-tree-settings'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type WorkspaceNotificationMuteDeps = {
  store: Pick<
    RuntimeStore,
    | 'getUI'
    | 'getRepo'
    | 'getRepoRegistrations'
    | 'getWorktreeMeta'
    | 'getAllWorktreeLineage'
    | 'getFolderWorkspaces'
  > & { getSettings: () => { notifications?: NotificationSettings } & ProjectTreeSettings }
  resolvedWorktrees: readonly Worktree[] | null
  cachedGitRows: (repo: Repo) => readonly GitWorktreeInfo[] | undefined
}

/** `workspaceId` is the sidebar's id: a worktree id, or `folder:<id>` for a folder workspace. */
export function isWorkspaceNotificationMuted(
  deps: WorkspaceNotificationMuteDeps,
  workspaceId: string
): boolean {
  // Why: host-originated phone pushes bypass the renderer, so the user's per-worktree mute is applied here too.
  if (deps.store.getUI?.()?.notificationsMutedByWorktree?.[workspaceId] === true) {
    return true
  }
  return (
    deps.store.getSettings().notifications?.notifyHiddenWorkspaces === false &&
    isWorkspaceHiddenBySidebarFilters(deps, workspaceId)
  )
}

function cachedGitRow(
  deps: WorkspaceNotificationMuteDeps,
  repo: Repo,
  id: string,
  hostId: Worktree['hostId']
): GitWorktreeInfo | undefined {
  // A bare workspace id cannot select between registrations on different hosts.
  if (
    deps.store.getRepoRegistrations?.(repo.id).length !== 1 ||
    (hostId && hostId !== getRepoExecutionHostId(repo))
  ) {
    return undefined
  }
  const path = splitWorktreeId(id)?.worktreePath
  return deps.cachedGitRows(repo)?.find((row) => row.path === path)
}

export function isWorkspaceHiddenBySidebarFilters(
  deps: WorkspaceNotificationMuteDeps,
  workspaceId: string
): boolean {
  const ui = deps.store.getUI?.()
  if (!ui) {
    return false
  }
  const hideOtherClients = ui.hideWorkspacesFromOtherDevices === true
  const switches: WorkspaceKindSwitches = {
    hideDefaultBranchWorkspace: ui.hideDefaultBranchWorkspace === true,
    hideAutomationGeneratedWorkspaces: ui.hideAutomationGeneratedWorkspaces === true,
    hideCliCreatedWorkspaces: ui.hideCliCreatedWorkspaces === true,
    hideDetachedHeadWorkspaces: ui.hideDetachedHeadWorkspaces === true
  }
  if (!hideOtherClients && !Object.values(switches).some(Boolean)) {
    return false
  }
  const folderScope = parseWorkspaceKey(workspaceId)
  if (folderScope?.type === 'folder') {
    // Folder rows answer only the other-client switch, as in the sidebar.
    const folder = deps.store
      .getFolderWorkspaces?.()
      .find((item) => item.id === folderScope.folderWorkspaceId)
    return (
      hideOtherClients &&
      folder !== undefined &&
      isWorkspaceOwnedBySomeoneElse(folder, EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT)
    )
  }
  const projectChats = showsProjectChats(deps.store.getSettings(), ui.groupBy)
  const lineage = Object.values(deps.store.getAllWorktreeLineage?.() ?? {})
  const isRowHidden = (id: string): boolean => {
    const listed = deps.resolvedWorktrees?.find((worktree) => worktree.id === id)
    const meta = deps.store.getWorktreeMeta(id)
    if (!listed && !meta) {
      return false
    }
    if (
      hideOtherClients &&
      isWorkspaceOwnedBySomeoneElse(
        { creatorProvenance: listed?.creatorProvenance ?? meta?.creatorProvenance },
        EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT
      )
    ) {
      return true
    }
    const repo = deps.store.getRepo(getRepoIdFromWorktreeId(id))
    // Sort stamps invalidate the resolved rows while leaving the Git observation current.
    const git =
      deps.resolvedWorktrees === null &&
      repo &&
      meta &&
      (switches.hideDefaultBranchWorkspace || switches.hideDetachedHeadWorkspaces)
        ? cachedGitRow(deps, repo, id, meta.hostId)
        : undefined
    const kind = listed ?? {
      isMainWorktree: git?.isMainWorktree ?? false,
      branch: git?.branch ?? '',
      head: git?.head ?? '',
      ephemeralVmCheckoutMode: meta?.ephemeralVmCheckoutMode,
      automationProvenance: meta?.automationProvenance,
      cliProvenance: meta?.cliProvenance
    }
    // The project tree lists a main checkout's agents as the project's Chats on any branch, so they stay audible.
    const listedAsChats = projectChats && isDefaultBranchWorkspace(kind, repo)
    return isHiddenByWorkspaceKindSwitch(
      kind,
      repo,
      listedAsChats
        ? { ...switches, hideDefaultBranchWorkspace: false, hideDetachedHeadWorkspaces: false }
        : switches
    )
  }
  const seen = new Set<string>()
  const isShown = (id: string): boolean => {
    if (seen.has(id)) {
      return false
    }
    seen.add(id)
    return (
      !isRowHidden(id) ||
      lineage.some((entry) => entry.parentWorktreeId === id && isShown(entry.worktreeId))
    )
  }
  return !isShown(workspaceId)
}
