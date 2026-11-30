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
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'

export type UnreadBadgeCountSources = {
  worktreeBuckets: Readonly<Record<string, readonly Worktree[]>>
  folders: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  repoMap: Map<string, Repo>
  /** null when the sidebar shows every host. */
  visibleHostIds: ReadonlySet<ExecutionHostId> | null
  defaultHostId: ExecutionHostId
  /** null unless the sidebar hides workspaces created from other devices. */
  hiddenOtherDevicePairings: ReadonlyMap<string, string> | null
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

const NOT_OWNED_ELSEWHERE: readonly Worktree[] = []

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

/** Unread worktrees in one repo bucket; each row counts its flag, as the sidebar dot does. */
export function countUnreadWorktreesInBucket(
  worktrees: readonly Worktree[],
  sources: WorktreeCountSources
): BucketUnread {
  const pairings = sources.hiddenOtherDevicePairings
  // Why host-keyed: the sidebar shows same-id copies on two hosts as two rows; ids embed the repo, so buckets never share one.
  const unreadWorktrees = new Set<string>()
  let ownedElsewhere: Worktree[] | null = null
  for (const worktree of worktrees) {
    if (!worktree.isUnread || !isListedOnVisibleHost(worktree, sources)) {
      continue
    }
    if (pairings && isWorkspaceOwnedBySomeoneElse(worktree, pairings)) {
      ;(ownedElsewhere ??= []).push(worktree)
    } else {
      unreadWorktrees.add(getWorktreeHostIdentity(worktree))
    }
  }
  return { count: unreadWorktrees.size, ownedElsewhere: ownedElsewhere ?? NOT_OWNED_ELSEWHERE }
}

/** Of the rows hidden as another device's, those the sidebar keeps as the lineage parent of a row it shows. */
export function countUnreadParentsKeptByChildren(
  ownedElsewhere: readonly Worktree[],
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  sources: WorktreeCountSources
): number {
  const pairings = sources.hiddenOtherDevicePairings
  const shown = new Map<string, boolean>()
  const hasShownChild = (identity: string): boolean =>
    (childrenByParent.get(identity) ?? []).some(isShown)
  function isShown(row: Worktree): boolean {
    const identity = getWorktreeHostIdentity(row)
    const known = shown.get(identity)
    if (known !== undefined) {
      return known
    }
    // Why preset: a lineage loop must not recurse forever.
    shown.set(identity, false)
    const result =
      isListedOnVisibleHost(row, sources) &&
      (!pairings || !isWorkspaceOwnedBySomeoneElse(row, pairings) || hasShownChild(identity))
    shown.set(identity, result)
    return result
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
  const { projectGroups, visibleHostIds, defaultHostId, hiddenOtherDevicePairings } = sources
  const unread = sources.folders.filter((folder) => folder.isUnread)
  if (unread.length === 0) {
    return 0
  }
  const onVisibleHosts = filterFolderWorkspacesForVisibleHosts(
    unread,
    projectGroups,
    visibleHostIds,
    defaultHostId
  )
  const rows = getRenderableFolderWorkspaces(
    hiddenOtherDevicePairings
      ? filterFolderWorkspacesFromOtherDevices(onVisibleHosts, hiddenOtherDevicePairings)
      : onVisibleHosts,
    filterProjectGroupsForVisibleHosts(projectGroups, visibleHostIds, defaultHostId)
  )
  return new Set(rows.map(({ folderWorkspace }) => getFolderWorkspaceHostIdentity(folderWorkspace)))
    .size
}
