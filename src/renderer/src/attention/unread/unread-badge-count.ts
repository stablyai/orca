import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts
} from '../../../../shared/sidebar-list/hosts/host-filtering'
import { getRenderableFolderWorkspaces } from '../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import { selectListedThreadHomes } from '@/components/sidebar/worktree-list/listing/no-project-rows'
import { worktreeMatchesVisibleHost } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import type { AppState } from '@/store/types'
import { isThreadHomeOpen } from '@/store/workspaces/catalog/folders-on-offer'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  filterFolderWorkspacesFromOtherDevices,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../shared/workspace-view/workspace-creator-visibility'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { isThreadHomeRequestOrGroup } from '../../../../shared/folder-workspaces/thread-home'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import {
  createFolderParentListing,
  type HiddenProjects
} from '../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  directCopyIdentity,
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type UnreadBadgeCountSources = {
  worktreeBuckets: Readonly<Record<string, readonly Worktree[]>>
  folders: readonly FolderWorkspace[]
  botHomes?: ReadonlySet<string>
  projectGroups: readonly ProjectGroup[]
  repoMap: Map<string, Repo>
  /** null when the sidebar shows every host. */
  visibleHostIds: ReadonlySet<ExecutionHostId> | null
  defaultHostId: ExecutionHostId
  /** null unless the sidebar hides workspaces created from other devices. */
  hiddenOtherDevicePairings: ReadonlyMap<string, string> | null
  hiddenProjects: HiddenProjects
  relayedWslCopies?: RelayedWslCopies
}

type WorktreeCountSources = Omit<
  UnreadBadgeCountSources,
  'worktreeBuckets' | 'folders' | 'projectGroups' | 'botHomes'
>

export type UnreadBadgeLineage = {
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>
  /** Below a folder workspace or shown folder project, which lists even a hidden project's rows. */
  isListedByFolderParent: (identity: string) => boolean
}

export type BucketUnread = {
  count: number
  /** Unread rows hidden as another device's or in a hidden project; the sidebar still shows some for their lineage. */
  hiddenUnread: readonly Worktree[]
}

export const NO_HIDDEN_UNREAD: readonly Worktree[] = []

// Why: the sidebar never renders an archived worktree, nor one on a host it is not showing.
function isListedOnVisibleHost(worktree: Worktree, sources: WorktreeCountSources): boolean {
  return (
    !worktree.isArchived &&
    !isWorktreeRetiredByRemoval(worktree) &&
    worktreeMatchesVisibleHost(
      worktree,
      sources.visibleHostIds,
      sources.repoMap,
      sources.defaultHostId
    )
  )
}

function isOwnedElsewhere(worktree: Worktree, sources: WorktreeCountSources): boolean {
  const pairings = sources.hiddenOtherDevicePairings
  return pairings !== null && isWorkspaceOwnedBySomeoneElse(worktree, pairings)
}

export function indexUnreadBadgeLineage(
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  parentIdentityOf: (identity: string) => string | undefined,
  worktrees: readonly Worktree[],
  sources: WorktreeCountSources
): UnreadBadgeLineage {
  const { any, isFolderProjectAnchor } = sources.hiddenProjects
  if (!any) {
    return { childrenByParent, isListedByFolderParent: () => false }
  }
  const shownFolderProjects = isFolderProjectAnchor
    ? worktrees.filter(
        (row) =>
          isFolderProjectAnchor(row) &&
          isListedOnVisibleHost(row, sources) &&
          !isOwnedElsewhere(row, sources)
      )
    : []
  return {
    childrenByParent,
    isListedByFolderParent: createFolderParentListing(
      parentIdentityOf,
      new Set(shownFolderProjects.map(getWorktreeHostIdentity))
    )
  }
}

/** Unread worktrees in one repo bucket; each row counts its flag, as the sidebar dot does. */
export function countUnreadWorktreesInBucket(
  worktrees: readonly Worktree[],
  sources: WorktreeCountSources
): BucketUnread {
  // Why host-keyed: the sidebar shows same-id copies on two hosts as two rows; ids embed the repo, so buckets never share one.
  const unreadWorktrees = new Set<string>()
  const copies = sources.relayedWslCopies
  const shown: Worktree[] = []
  let hiddenUnread: Worktree[] | null = null
  for (const worktree of worktrees) {
    const { isUnread } = worktree
    if ((!isUnread && !copies) || !isListedOnVisibleHost(worktree, sources)) {
      continue
    }
    if (sources.hiddenProjects.isRowHidden(worktree) || isOwnedElsewhere(worktree, sources)) {
      if (isUnread) {
        ;(hiddenUnread ??= []).push(worktree)
      }
      continue
    }
    if (copies) {
      shown.push(worktree)
    }
    if (isUnread) {
      unreadWorktrees.add(getWorktreeHostIdentity(worktree))
    }
  }
  const listed = withoutRelayedWslCopies(shown, getWorktreeHostIdentity, copies)
  if (listed.length < shown.length) {
    const listedIdentities = new Set<string>(listed.map(getWorktreeHostIdentity))
    for (const identity of unreadWorktrees) {
      if (!listedIdentities.has(identity)) {
        unreadWorktrees.delete(identity)
      }
    }
  }
  if (copies && hiddenUnread) {
    // Why: relayed hosts have no pairing, so a relayed row counts here though its direct copy is another device's.
    const counted = new Set([...unreadWorktrees].map((id) => directCopyIdentity(id, copies)))
    hiddenUnread = hiddenUnread.filter((row) => !counted.has(getWorktreeHostIdentity(row)))
  }
  return { count: unreadWorktrees.size, hiddenUnread: hiddenUnread ?? NO_HIDDEN_UNREAD }
}

/** Of the unread rows hidden on their own, those the sidebar still lists: a hidden project's below a
 * folder, and another device's above a row it shows. */
export function countUnreadRowsKeptByLineage(
  hiddenUnread: readonly Worktree[],
  { childrenByParent, isListedByFolderParent }: UnreadBadgeLineage,
  sources: WorktreeCountSources,
  shownCache?: Map<string, boolean>
): number {
  const isInHiddenProject = (row: Worktree, identity: string): boolean =>
    sources.hiddenProjects.isRowHidden(row) && !isListedByFolderParent(identity)
  const shown = shownCache ?? new Map<string, boolean>()
  const markStackShown = (
    stack: readonly { identity: string | null; children: readonly Worktree[]; nextIndex: number }[]
  ): void => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const ancestorId = stack[index]!.identity
      if (ancestorId !== null) {
        shown.set(ancestorId, true)
      }
    }
  }
  // Why iterative: a deep hidden chain must not overflow the JS call stack.
  const hasShownChild = (startIdentity: string): boolean => {
    const startChildren = childrenByParent.get(startIdentity)
    if (!startChildren || startChildren.length === 0) {
      return false
    }
    const stack: { identity: string | null; children: readonly Worktree[]; nextIndex: number }[] = [
      { identity: null, children: startChildren, nextIndex: 0 }
    ]
    while (stack.length > 0) {
      const frame = stack.at(-1)!
      if (frame.nextIndex >= frame.children.length) {
        if (frame.identity !== null) {
          shown.set(frame.identity, false)
        }
        stack.pop()
        continue
      }
      const child = frame.children[frame.nextIndex++]!
      const childIdentity = getWorktreeHostIdentity(child)
      const known = shown.get(childIdentity)
      if (known === true) {
        markStackShown(stack)
        return true
      }
      if (known === false) {
        continue
      }
      if (!isListedOnVisibleHost(child, sources) || isInHiddenProject(child, childIdentity)) {
        shown.set(childIdentity, false)
        continue
      }
      if (!isOwnedElsewhere(child, sources)) {
        shown.set(childIdentity, true)
        markStackShown(stack)
        return true
      }
      // Why preset: a lineage loop must not revisit nodes on the active path.
      shown.set(childIdentity, false)
      const grandChildren = childrenByParent.get(childIdentity)
      if (grandChildren && grandChildren.length > 0) {
        stack.push({ identity: childIdentity, children: grandChildren, nextIndex: 0 })
      }
    }
    return false
  }
  const kept = new Set<string>()
  for (const row of hiddenUnread) {
    const identity = getWorktreeHostIdentity(row)
    if (
      !isInHiddenProject(row, identity) &&
      (!isOwnedElsewhere(row, sources) || hasShownChild(identity))
    ) {
      kept.add(identity)
    }
  }
  return withoutRelayedWslCopies([...kept], (identity) => identity, sources.relayedWslCopies).length
}

/** Unread folder workspaces through the same membership steps the sidebar runs before building rows. */
export function countUnreadFolderRows(
  sources: Omit<UnreadBadgeCountSources, 'worktreeBuckets' | 'repoMap' | 'hiddenProjects'>
): number {
  const { projectGroups, visibleHostIds, defaultHostId, hiddenOtherDevicePairings } = sources
  const unread = sources.folders.filter((folder) => folder.isUnread)
  if (unread.length === 0) {
    return 0
  }
  const copies = sources.relayedWslCopies
  const onVisibleHosts = filterFolderWorkspacesForVisibleHosts(
    copies ? sources.folders : unread,
    projectGroups,
    visibleHostIds,
    defaultHostId
  )
  const visible = hiddenOtherDevicePairings
    ? filterFolderWorkspacesFromOtherDevices(onVisibleHosts, hiddenOtherDevicePairings)
    : onVisibleHosts
  const folders = getRenderableFolderWorkspaces(
    visible,
    filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIds, defaultHostId)
  ).map(({ folderWorkspace }) => folderWorkspace)
  // The catalog hides the Bots project group, but its homes still carry the workspace unread flag.
  if (sources.botHomes?.size) {
    for (const folder of visible) {
      if (!folder.isArchived && sources.botHomes.has(getFolderWorkspaceHostIdentity(folder))) {
        folders.push(folder)
      }
    }
  }
  const shown = withoutRelayedWslCopies(folders, getFolderWorkspaceHostIdentity, copies)
  return new Set(shown.filter((folder) => folder.isUnread).map(getFolderWorkspaceHostIdentity)).size
}

/** The unread "No project" folders with a card, as one comparable string; '' when none could count.
 * Runs on every store write, so it scans the folders only when their list changes. */
export function createOpenUnreadThreadHomeReader(): (state: AppState) => string {
  let folders: readonly FolderWorkspace[] | undefined
  let unreadKeys: readonly string[] = []
  return (state) => {
    if (state.settings?.experimentalUnifiedSidebar !== true) {
      return ''
    }
    const next = selectFolderWorkspaces(state)
    if (next !== folders) {
      folders = next
      unreadKeys = next
        .filter(
          (folder) =>
            isThreadHomeRequestOrGroup(folder.projectGroupId) &&
            folder.isUnread &&
            !folder.isArchived
        )
        .map(({ id }) => folderWorkspaceKey(id))
    }
    return unreadKeys.length === 0
      ? ''
      : unreadKeys
          .filter((key) => isThreadHomeOpen(state, key))
          // The shared folder counts only while it has a tab.
          .map((key) => (state.unifiedTabsByWorktree[key]?.length ? key : `${key}:empty`))
          .join()
  }
}

/** Unread "No project" cards. Like the other counts, this ignores the project filter and popped-out windows. */
export function countUnreadThreadHomes(
  state: AppState,
  {
    hiddenOtherDevicePairings,
    relayedWslCopies
  }: Pick<UnreadBadgeCountSources, 'hiddenOtherDevicePairings' | 'relayedWslCopies'>
): number {
  return selectListedThreadHomes(state, {
    ignoreProjectFilter: true,
    hidePoppedOutWorkspaces: false,
    hideWorkspacesFromOtherDevices: hiddenOtherDevicePairings !== null,
    pairedDeviceIdsByEnvironment: hiddenOtherDevicePairings ?? undefined,
    relayedWslCopies
  }).filter(({ isUnread }) => isUnread).length
}
