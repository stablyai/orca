import { useMemo } from 'react'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineRepoDistro,
  selectWslBridgeOfflineWorkspaceDistro,
  wslBridgeOfflineMappedDistro,
  type WslBridgeOfflineOwner
} from '@/components/wsl-move/distro-offline/wsl-bridge-offline'
import {
  useWslMappedDriveShares,
  wslMappedDriveLetterOf
} from '@/components/wsl-move/wsl-mapped-drive-share-store'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'

const OFFLINE = { wslBridgeOffline: true }
const NO_LETTERS: readonly string[] = []
const NO_WORKSPACES: readonly Worktree[] = []

/** Where an offline WSL workspace is marked: its project's heading covers it, or only its row can. */
type OfflinePlace = 'heading' | 'row'

type OfflineWslPlaces = {
  heading: (owner: WslBridgeOfflineOwner) => boolean
  of: (worktree: Worktree, repo: Repo | null | undefined) => OfflinePlace | null
}

const localPath = (owner: WslBridgeOfflineOwner): string | null =>
  selectWslBridgeOfflineLocalPath(OFFLINE, owner)

const folderOwner = (worktree: Worktree): WslBridgeOfflineOwner => ({
  path: worktree.path,
  executionHostId: getWorktreeExecutionHostId(worktree, undefined)
})

/** Which projects and workspaces the ended WSL bridge left offline; null while it runs. */
export function useOfflineWslPlaces(
  repos: readonly Repo[],
  projectGroups: readonly ProjectGroup[],
  workspaces: readonly Worktree[]
): OfflineWslPlaces | null {
  const offline = useAppStoreKey('wslBridgeOffline')
  const letters = useMemo(() => {
    if (!offline) {
      return NO_LETTERS
    }
    const localRepoIds = new Set(repos.filter(localPath).map(({ id }) => id))
    const paths = [
      ...repos.map(localPath),
      ...projectGroups.map((group) => localPath({ ...group, path: group.parentPath })),
      ...workspaces.map((worktree) =>
        localRepoIds.has(worktree.repoId) ? worktree.path : localPath(folderOwner(worktree))
      )
    ]
    const letters = paths.flatMap((path) => (path && wslMappedDriveLetterOf(path)) || [])
    return [...new Set(letters)].filter((letter) => letter !== 'C').sort()
  }, [offline, repos, projectGroups, workspaces])
  const shares = useWslMappedDriveShares(letters)
  return useMemo(() => {
    if (!offline) {
      return null
    }
    const shareOf = (path: string | null): string | null =>
      (path && shares.get(wslMappedDriveLetterOf(path) ?? '')) || null
    const heading = (owner: WslBridgeOfflineOwner): boolean => {
      const path = localPath(owner)
      return (
        selectWslBridgeOfflineRepoDistro(OFFLINE, owner) !== null ||
        wslBridgeOfflineMappedDistro(path, shareOf(path)) !== null
      )
    }
    const of: OfflineWslPlaces['of'] = (worktree, repo) => {
      if (repo) {
        if (heading(repo)) {
          return 'heading'
        }
        const inside = selectWslBridgeOfflineWorkspaceDistro(OFFLINE, repo, worktree.path, {
          owner: shareOf(repo.path),
          workspace: shareOf(worktree.path)
        })
        return inside ? 'row' : null
      }
      if (!heading(folderOwner(worktree))) {
        return null
      }
      const groupId = projectGroupIdFromRepoId(worktree.repoId)
      const parent = projectGroups.find(({ id }) => id === groupId)?.parentPath
      return parent && isPathInsideOrEqual(parent, worktree.path) ? 'heading' : 'row'
    }
    return { heading, of }
  }, [offline, shares, projectGroups])
}

/** Per project, one of `offline` to list, unless a thread or the open workspace stands for it. */
function unlistedOfflineWorkspaces(
  offline: readonly Worktree[],
  active: ReadonlyMap<string, Worktree>,
  current: Worktree | undefined
): readonly Worktree[] {
  if (offline.length === 0) {
    return NO_WORKSPACES
  }
  const listed = new Set(
    offline
      .filter((worktree) => worktree === current || active.has(getWorktreeHostIdentity(worktree)))
      .map(({ repoId }) => repoId)
  )
  const byProject = new Map<string, Worktree>()
  for (const worktree of offline) {
    if (
      !listed.has(worktree.repoId) &&
      (worktree.isMainWorktree || !byProject.has(worktree.repoId))
    ) {
      byProject.set(worktree.repoId, worktree)
    }
  }
  return [...byProject.values()]
}

/** One workspace for each offline project without a thread or a row, which would look lost. */
export function useUnlistedOfflineWorkspaces({
  places,
  groupBy,
  workspaces,
  repoOf,
  active,
  current
}: {
  places: OfflineWslPlaces | null
  groupBy: UnifiedSidebarView['threadGroupBy']
  workspaces: readonly Worktree[]
  repoOf: (worktree: Worktree) => Repo | undefined
  /** The workspaces that have a thread, by host-qualified identity. */
  active: ReadonlyMap<string, Worktree>
  current: Worktree | undefined
}): {
  offlineWorkspaces: readonly Worktree[]
  /** Those that need a row only where another copy of their project has the heading. */
  offlineCopies: readonly Worktree[]
} {
  const { rows, copies } = useMemo(() => {
    const rows: Worktree[] = []
    const copies: Worktree[] = []
    for (const worktree of places ? workspaces : NO_WORKSPACES) {
      const repo = repoOf(worktree)
      const place = isThreadHomeWorktree(worktree) ? null : places?.of(worktree, repo)
      if (place === 'row' || (place === 'heading' && groupBy !== 'repo')) {
        rows.push(worktree)
      } else if (place === 'heading' && repo) {
        copies.push(worktree)
      }
    }
    return { rows, copies }
  }, [places, workspaces, repoOf, groupBy])
  const keep = useShallow((items: readonly Worktree[]) => items)
  const keepCopies = useShallow((items: readonly Worktree[]) => items)
  return {
    offlineWorkspaces: keep(
      useMemo(() => unlistedOfflineWorkspaces(rows, active, current), [rows, active, current])
    ),
    offlineCopies: keepCopies(
      useMemo(() => unlistedOfflineWorkspaces(copies, active, current), [copies, active, current])
    )
  }
}
