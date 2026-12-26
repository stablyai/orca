import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/files/access/file-owner-runtime-target'
import {
  usePluginWorktreeBadges,
  type ActivePluginWorktreeBadge
} from '@/store/plugins/worktree-badges/plugin-worktree-badges'
import {
  getSshTargetIdForExecutionHost,
  getWorktreeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  folderScanKey,
  createFolderScanSnapshot,
  requestFolderScan,
  subscribeFolderScans
} from './plugin-badge-folder-scans'

export type PluginBadgeWorktree = Pick<Worktree, 'id' | 'path' | 'hostId'>
export type PluginBadgeRepo = Pick<Repo, 'connectionId' | 'executionHostId'> | null | undefined

/** A badge matching a workspace, with the folders that hold its marker; `''` is the workspace
 *  folder itself. */
export type PluginWorktreeBadgeMatch = {
  badge: ActivePluginWorktreeBadge
  folders: readonly string[]
}

/** Badges whose `when` matches the workspace. A new `recheckToken` (such as on activation)
 *  repeats scans older than the rescan delay. */
export function useMatchingPluginWorktreeBadges(
  worktree: PluginBadgeWorktree,
  repo: PluginBadgeRepo,
  recheckToken?: unknown
): PluginWorktreeBadgeMatch[] {
  const badges = usePluginWorktreeBadges()
  // Why: plugin commands run in this app's plugin host, which cannot reach a paired server's
  // workspaces, so their folders are never searched.
  const ownedHere = useAppStoreFieldsWhen(
    badges.length > 0,
    workspaceOwnerKeys,
    (state) => getRuntimeTargetForWorktreeOwner(state, worktree.id)?.kind === 'local',
    false
  )
  const connectionId = getSshTargetIdForExecutionHost(
    getWorktreeExecutionHostId(worktree, repo ?? undefined)
  )
  const root = useMemo(
    () => (ownedHere && worktree.path ? { path: worktree.path, connectionId } : null),
    [ownedHere, worktree.path, connectionId]
  )
  const candidates = useMemo(
    () => (root ? badges.filter((badge) => badge.when.host === 'any' || !root.connectionId) : []),
    [badges, root]
  )
  const keys = useMemo(
    () => (root ? [...new Set(candidates.map((badge) => folderScanKey(root, badge.when)))] : []),
    [candidates, root]
  )
  // Why per key: a card repeats its work only when one of its own scans changes.
  const subscribe = useCallback(
    (listener: () => void) => subscribeFolderScans(keys, listener),
    [keys]
  )
  const getSnapshot = useMemo(() => createFolderScanSnapshot(keys), [keys])
  const folderScans = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!root) {
      return
    }
    const now = Date.now()
    candidates.forEach((badge) => requestFolderScan(root, badge.when, now))
  }, [candidates, root, recheckToken])

  return useMemo(() => {
    if (!root) {
      return []
    }
    const foldersByKey = new Map(folderScans.map((folders, index) => [keys[index], folders]))
    return candidates.flatMap((badge) => {
      const folders = foldersByKey.get(folderScanKey(root, badge.when)) ?? []
      return folders.length > 0 ? [{ badge, folders }] : []
    })
  }, [candidates, root, keys, folderScans])
}
