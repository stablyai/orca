import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts
} from '../../../../shared/sidebar-list/hosts/host-filtering'
import { getRenderableFolderWorkspaces } from '../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import { worktreeMatchesVisibleHost } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import {
  filterFolderWorkspacesFromOtherDevices,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../shared/workspace-view/workspace-creator-visibility'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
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
import { isExecutionHostHidden } from '../../../../shared/execution-host/hidden-remote-hosts'

export type UnreadBadgeCountSources = {
  worktreeBuckets: Readonly<Record<string, readonly Worktree[]>>
  folders: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  repoMap: Map<string, Repo>
  /** null when the sidebar shows every host. */
  visibleHostIds: ReadonlySet<ExecutionHostId> | null
  /** Remote hosts hidden by user preference on this client. */
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
  defaultHostId: ExecutionHostId
  /** null unless the sidebar hides workspaces created from other devices. */
  hiddenOtherDevicePairings: ReadonlyMap<string, string> | null
  relayedWslCopies?: RelayedWslCopies
}

type WorktreeCountSources = Omit<
  UnreadBadgeCountSources,
  'worktreeBuckets' | 'folders' | 'projectGroups'
>

export type BucketUnread = {
  count: number
  /** Unread rows hidden only as another device's; the sidebar still shows one that is a shown row's lineage parent. */
  ownedElsewhere: readonly Worktree[]
}

export const NOT_OWNED_ELSEWHERE: readonly Worktree[] = []

// Why: the sidebar never renders an archived worktree, nor one on a host it is not showing.
function isListedOnVisibleHost(worktree: Worktree, sources: WorktreeCountSources): boolean {
  if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
    return false
  }
  if (sources.hiddenHostIds && sources.hiddenHostIds.size > 0) {
    const hostId = getWorktreeExecutionHostId(
      worktree,
      sources.repoMap.get(worktree.repoId),
      sources.defaultHostId
    )
    if (isExecutionHostHidden(hostId, sources.hiddenHostIds)) {
      return false
    }
  }
  return worktreeMatchesVisibleHost(
    worktree,
    sources.visibleHostIds,
    sources.repoMap,
    sources.defaultHostId
  )
}

/** Unread worktrees in one repo bucket; each row counts its flag, as the sidebar dot does. */
export function countUnreadWorktreesInBucket(
  worktrees: readonly Worktree[],
  sources: WorktreeCountSources
): BucketUnread {
  const pairings = sources.hiddenOtherDevicePairings
  // Why host-keyed: the sidebar shows same-id copies on two hosts as two rows; ids embed the repo, so buckets never share one.
  const unreadWorktrees = new Set<string>()
  const copies = sources.relayedWslCopies
  const shown: Worktree[] = []
  let ownedElsewhere: Worktree[] | null = null
  for (const worktree of worktrees) {
    const { isUnread } = worktree
    if ((!isUnread && !copies) || !isListedOnVisibleHost(worktree, sources)) {
      continue
    }
    if (pairings && isWorkspaceOwnedBySomeoneElse(worktree, pairings)) {
      if (isUnread) {
        ;(ownedElsewhere ??= []).push(worktree)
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
  if (copies && ownedElsewhere) {
    // Why: relayed hosts have no pairing, so a relayed row counts here though its direct copy is another device's.
    const counted = new Set([...unreadWorktrees].map((id) => directCopyIdentity(id, copies)))
    ownedElsewhere = ownedElsewhere.filter((row) => !counted.has(getWorktreeHostIdentity(row)))
  }
  return { count: unreadWorktrees.size, ownedElsewhere: ownedElsewhere ?? NOT_OWNED_ELSEWHERE }
}

/** Of the rows hidden as another device's, those the sidebar keeps as the lineage parent of a row it shows. */
export function countUnreadParentsKeptByChildren(
  ownedElsewhere: readonly Worktree[],
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  sources: WorktreeCountSources,
  shownCache?: Map<string, boolean>
): number {
  const pairings = sources.hiddenOtherDevicePairings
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
      if (!isListedOnVisibleHost(child, sources)) {
        shown.set(childIdentity, false)
        continue
      }
      if (!pairings || !isWorkspaceOwnedBySomeoneElse(child, pairings)) {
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
  for (const row of ownedElsewhere) {
    const identity = getWorktreeHostIdentity(row)
    if (hasShownChild(identity)) {
      kept.add(identity)
    }
  }
  return kept.size
}

/** Unread folder workspaces through the same membership steps the sidebar runs before building rows. */
export function countUnreadFolderRows(
  sources: Omit<UnreadBadgeCountSources, 'worktreeBuckets' | 'repoMap'>
): number {
  const { projectGroups, visibleHostIds, hiddenHostIds, defaultHostId, hiddenOtherDevicePairings } =
    sources
  const unread = sources.folders.filter((folder) => folder.isUnread)
  if (unread.length === 0) {
    return 0
  }
  const copies = sources.relayedWslCopies
  const onVisibleHosts = filterFolderWorkspacesForVisibleHosts(
    copies ? sources.folders : unread,
    projectGroups,
    visibleHostIds,
    defaultHostId,
    hiddenHostIds
  )
  const rows = getRenderableFolderWorkspaces(
    hiddenOtherDevicePairings
      ? filterFolderWorkspacesFromOtherDevices(onVisibleHosts, hiddenOtherDevicePairings)
      : onVisibleHosts,
    filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIds, defaultHostId, hiddenHostIds)
  )
  const shown = withoutRelayedWslCopies(
    rows.map(({ folderWorkspace }) => folderWorkspace),
    getFolderWorkspaceHostIdentity,
    copies
  )
  return new Set(shown.filter((folder) => folder.isUnread).map(getFolderWorkspaceHostIdentity)).size
}
