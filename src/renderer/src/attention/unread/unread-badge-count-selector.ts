import type { PairedDeviceIds } from '@/store/slices/runtime-status/paired-device-id-slot'
import { getVisibleWorkspaceHostIdSet } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import {
  indexHiddenProjects,
  projectsHiddenHostsRevision
} from '../../../../shared/project/catalog/hidden-projects'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import type { RelayedWslCopies } from '../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import type { AppState } from '@/store/types'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadFolderRows,
  countUnreadThreadHomes,
  createOpenUnreadThreadHomeReader
} from './unread-badge-count'
import { createKeptUnreadRowCounter } from './unread-badge-kept-rows'
import { sameCreatorProvenance } from './unread-badge-lineage-invalidation'
import { createRepoUnreadCounts, type WorktreeCountScope } from './unread-badge-repo-counts'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

function sameHostScope(previous: AppState, next: AppState): boolean {
  return (
    previous.workspaceHostScope === next.workspaceHostScope &&
    previous.visibleWorkspaceHostIds === next.visibleWorkspaceHostIds &&
    previous.settings?.activeRuntimeEnvironmentId === next.settings?.activeRuntimeEnvironmentId &&
    previous.hideWorkspacesFromOtherDevices === next.hideWorkspacesFromOtherDevices
  )
}

/** The folder fields the count reads; activity timestamps and names are not among them. */
function sameBadgeFolder(previous: FolderWorkspace, next: FolderWorkspace): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.isUnread === next.isUnread &&
      previous.isArchived === next.isArchived &&
      previous.projectGroupId === next.projectGroupId &&
      previous.executionHostId === next.executionHostId &&
      previous.connectionId === next.connectionId &&
      sameCreatorProvenance(previous.creatorProvenance, next.creatorProvenance))
  )
}

function sameFolderInputs(previous: AppState, next: AppState): boolean {
  const previousFolders = selectFolderWorkspaces(previous)
  const nextFolders = selectFolderWorkspaces(next)
  return (
    previous.projectGroups === next.projectGroups &&
    (previousFolders === nextFolders ||
      (previousFolders.length === nextFolders.length &&
        nextFolders.every((folder, index) => sameBadgeFolder(previousFolders[index]!, folder))))
  )
}

function samePairings(
  previous: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string> | null
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous || !next || previous.size !== next.size) {
    return false
  }
  for (const [environmentId, deviceId] of next) {
    if (previous.get(environmentId) !== deviceId) {
      return false
    }
  }
  return true
}

/** The paired device ids while other devices' workspaces are hidden; the same map until an id changes. */
function createHiddenDevicePairingsReader(): (
  state: AppState
) => ReadonlyMap<string, string> | null {
  let slot: PairedDeviceIds | null = null
  let pairings: ReadonlyMap<string, string> | null = null
  return (state) => {
    const next = state.hideWorkspacesFromOtherDevices ? state.pairedDeviceIdByEnvironmentId : null
    if (next !== slot) {
      slot = next
      const resolved = next?.resolve() ?? null
      // Why by content: a catalog edit that keeps every device id must not recount rows.
      pairings = samePairings(pairings, resolved) ? pairings : resolved
    }
    return pairings
  }
}

type BadgeInputs = {
  state: AppState
  pairings: ReadonlyMap<string, string> | null
  relayedWslCopies: RelayedWslCopies | undefined
  hiddenHostsRevision: ReturnType<typeof projectsHiddenHostsRevision>
  threadHomes: string
  botHomes: ReadonlySet<string> | undefined
}

/** Inputs every count reads: which hosts, devices and projects the sidebar shows. */
function sameSidebarScope(previous: BadgeInputs, next: BadgeInputs): boolean {
  return (
    previous.pairings === next.pairings &&
    previous.relayedWslCopies === next.relayedWslCopies &&
    previous.hiddenHostsRevision === next.hiddenHostsRevision &&
    sameHostScope(previous.state, next.state)
  )
}

function readWorktreeCountScope({
  state,
  pairings,
  relayedWslCopies
}: BadgeInputs): WorktreeCountScope {
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  return {
    repoMap: getIndexedRepoMap(state.repos),
    visibleHostIds: getVisibleWorkspaceHostIdSet(state),
    defaultHostId,
    hiddenOtherDevicePairings: pairings,
    hiddenProjects: indexHiddenProjects(state.repos, defaultHostId),
    relayedWslCopies
  }
}

function countUnreadFolders(
  { state, threadHomes, botHomes }: BadgeInputs,
  scope: WorktreeCountScope
): number {
  const rows = countUnreadFolderRows({
    ...scope,
    folders: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    botHomes
  })
  return threadHomes ? rows + countUnreadThreadHomes(state, scope) : rows
}

/** Subscribe the Dock sync to the badge integer. Activity stamps and host health live in their own slots, so those writes leave every input here unchanged; addressed worktree writes update only the changed repo keys. */
export function createUnreadBadgeCountSelector(): (
  state: AppState,
  relayedWslCopies?: RelayedWslCopies,
  botHomes?: ReadonlySet<string>
) => number {
  const readPairings = createHiddenDevicePairingsReader()
  const readOpenUnreadThreadHomes = createOpenUnreadThreadHomeReader()
  const repoCounts = createRepoUnreadCounts()
  const countKeptRows = createKeptUnreadRowCounter()
  let folderCount = 0
  let lastInputs: BadgeInputs | null = null

  return (state, relayedWslCopies, botHomes) => {
    const inputs: BadgeInputs = {
      state,
      pairings: readPairings(state),
      relayedWslCopies,
      botHomes,
      hiddenHostsRevision: projectsHiddenHostsRevision(),
      threadHomes: readOpenUnreadThreadHomes(state)
    }
    /** Null when the sidebar's scope moved, so nothing counted before still holds. */
    const previous = lastInputs && sameSidebarScope(lastInputs, inputs) ? lastInputs : null
    let scope: WorktreeCountScope | null = null
    // Why lazy: an unchanged write builds no host scope.
    const scopeOf = (): WorktreeCountScope => (scope ??= readWorktreeCountScope(inputs))

    const repoChanges = repoCounts.update(
      selectWorktreesByRepo(state),
      previous?.state.repos === state.repos ? selectWorktreesByRepo(previous.state) : null,
      scopeOf
    )
    if (
      !previous ||
      previous.threadHomes !== inputs.threadHomes ||
      previous.botHomes !== inputs.botHomes ||
      !sameFolderInputs(previous.state, state)
    ) {
      folderCount = countUnreadFolders(inputs, scopeOf())
    }
    const keptRowCount = countKeptRows({
      previous: previous?.state,
      state,
      repoChanges,
      hiddenUnreadByRepo: repoCounts.hiddenUnreadByRepo,
      scopeOf
    })
    lastInputs = inputs
    return repoCounts.total() + keptRowCount + folderCount
  }
}
