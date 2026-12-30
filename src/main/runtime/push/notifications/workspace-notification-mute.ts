// Apply this host's persisted sidebar filters (Hide by status included) to phone pushes, never the shared unread dot or paired-client settings.
// Main lacks renderer tab state, so sleeping stays renderer-owned; host-local rows need no paired-device ownership map.
// Missing UI/workspace state and hidden parents with shown lineage children fail open.
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo, Worktree } from '../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isHiddenByWorkspaceKindSwitch,
  type WorkspaceKindSwitches
} from '../../../../shared/worktree/visibility/workspace-kinds'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../shared/workspace-view/workspace-creator-visibility'
import type { NotificationSettings } from '../../../../shared/notifications/notification-settings-types'
import { NO_WORKSPACE_ROW_FILTERS } from '#shared/workspace-view/workspace-row-filters'
import {
  getWorkspaceStatus,
  normalizeWorkspaceStatuses
} from '#shared/workspace/status/workspace-statuses'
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
  > & { getSettings: () => { notifications?: NotificationSettings } }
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
    deps.store.getRepoRegistrations(repo.id).length !== 1 ||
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
  const hiddenStatusIds =
    ui.hideWorkspacesByStatus !== true
      ? []
      : Array.isArray(ui.hiddenWorkspaceStatusIds)
        ? ui.hiddenWorkspaceStatusIds
        : NO_WORKSPACE_ROW_FILTERS.hiddenWorkspaceStatusIds
  if (!hideOtherClients && !Object.values(switches).some(Boolean) && hiddenStatusIds.length === 0) {
    return false
  }
  const statuses = normalizeWorkspaceStatuses(ui.workspaceStatuses)
  const isStatusHidden = (row: Pick<Worktree, 'workspaceStatus'>): boolean =>
    hiddenStatusIds.length > 0 && hiddenStatusIds.includes(getWorkspaceStatus(row, statuses))
  const folderScope = parseWorkspaceKey(workspaceId)
  if (folderScope?.type === 'folder') {
    // Folder rows answer only the status and other-client switches, as in the sidebar.
    const folders = deps.store
      .getFolderWorkspaces()
      .filter((item) => item.id === folderScope.folderWorkspaceId)
    return (
      folders.length > 0 &&
      folders.every(
        (folder) =>
          isStatusHidden(folder) ||
          (hideOtherClients &&
            isWorkspaceOwnedBySomeoneElse(folder, EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT))
      )
    )
  }
  const lineage = Object.values(deps.store.getAllWorktreeLineage())
  type Row = { listed?: Worktree; meta?: ReturnType<RuntimeStore['getWorktreeMeta']> }
  // A push names no host, so same-id rows on other hosts count too: hidden only when every one is.
  const rowsFor = (id: string): Row[] => {
    const meta = deps.store.getWorktreeMeta(id)
    const listed = deps.resolvedWorktrees?.filter((worktree) => worktree.id === id) ?? []
    // A resolved row already carries its own host's metadata; the legacy row belongs to one host.
    // An archived twin is leaving the sidebar, so only live rows vote, as in the renderer's mute.
    if (listed.length > 0) {
      return listed.filter((row) => !row.isArchived).map((row) => ({ listed: row }))
    }
    // The legacy row stands for its first host only: it vouches only for a live repo on exactly one host.
    const hosts = deps.store.getRepoRegistrations(getRepoIdFromWorktreeId(id)).length
    return meta && !meta.isArchived && hosts === 1 ? [{ meta }] : []
  }
  const isRowHidden = (id: string, { listed, meta }: Row): boolean => {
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
      !listed &&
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
    return isHiddenByWorkspaceKindSwitch(kind, repo, switches)
  }
  const instanceOf = ({ listed, meta }: Row): string | undefined =>
    listed?.instanceId ?? meta?.instanceId
  const shown = new Map<string, boolean>()
  // An edge names both instances, so a same-id row on another host neither gains nor lends a child.
  const isShown = (id: string, instanceId?: string): boolean => {
    const key = instanceId ? `${id}\0${instanceId}` : id
    const known = shown.get(key)
    if (known !== undefined) {
      return known
    }
    shown.set(key, false)
    const hasShownChild = (row: Row): boolean => {
      const parentInstanceId = instanceOf(row)
      return lineage.some(
        (entry) =>
          entry.parentWorktreeId === id &&
          (!parentInstanceId || entry.parentWorktreeInstanceId === parentInstanceId) &&
          isShown(entry.worktreeId, entry.worktreeInstanceId)
      )
    }
    const allRows = rowsFor(id)
    const rows = instanceId
      ? allRows.filter((row) => !instanceOf(row) || instanceOf(row) === instanceId)
      : allRows
    // Status is a hard boundary: a shown child never brings back a status-hidden row.
    const result =
      allRows.length === 0 ||
      rows.some(
        (row) =>
          !isStatusHidden(row.listed ?? row.meta ?? {}) &&
          (!isRowHidden(id, row) || hasShownChild(row))
      )
    shown.set(key, result)
    return result
  }
  return !isShown(workspaceId)
}
