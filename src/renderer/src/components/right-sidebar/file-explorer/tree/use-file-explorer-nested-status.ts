import { useMemo, useState, useEffect, useSyncExternalStore } from 'react'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getRuntimeGitChildCheckoutStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { onGitStatusRead } from '@/store/slices/editor/git/git-status-read-signal'
import { useWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import {
  checkoutPlan,
  readCheckoutRows,
  explorerStatusEntries,
  type CheckoutRows,
  type CheckoutPlan
} from '../../../../../../shared/git/status/explorer-checkout-status'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DirCache } from './file-explorer-types'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'

export function useFileExplorerNestedStatus({
  worktreeId,
  worktreePath,
  rootEntries,
  effectiveExpanded,
  rowProjection,
  dirCache
}: {
  worktreeId: string | null
  worktreePath: string | null
  rootEntries: readonly GitStatusEntry[]
  effectiveExpanded: Set<string>
  rowProjection: FileExplorerRowProjection
  dirCache: Readonly<Record<string, DirCache>>
}) {
  const visible = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const key = useMemo(() => {
    if (!visible || !worktreeId || !worktreePath) {
      return null
    }
    const folders = rowProjection.getRowsByPaths(effectiveExpanded).flatMap((row) => {
      const dir = dirCache[row.path]
      return row.isDirectory &&
        row.path !== worktreePath &&
        !row.outsideProject &&
        !dir?.outsideProject
        ? [{ path: row.relativePath, marker: !!dir?.hasGitMarker }]
        : []
    })
    const plan = checkoutPlan(rootEntries, folders)
    return plan && JSON.stringify(plan)
  }, [visible, worktreeId, worktreePath, rowProjection, effectiveExpanded, dirCache, rootEntries])
  const id = key ? worktreeId : null
  const target = useWorktreeGitOwnerTarget(id)
  const connectionId = useAppStoreFields(
    ['folderWorkspaces', 'projectGroups', 'repos', 'worktreesByRepo'],
    (s) => getConnectionIdFromState(s, id)
  )
  const scope = useMemo(
    () =>
      key && id && worktreePath && target && connectionId !== undefined
        ? {
            plan: JSON.parse(key) as CheckoutPlan,
            context: {
              target,
              worktreeId: id,
              worktreePath,
              connectionId: connectionId ?? undefined
            }
          }
        : null,
    [key, id, worktreePath, target, connectionId]
  )
  const [result, setResult] = useState<{ scope: typeof scope; rows: CheckoutRows }>()
  useEffect(() => {
    if (!scope) {
      setResult(undefined)
      return
    }
    let controller: AbortController | undefined
    const refresh = () => {
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      void readCheckoutRows(
        scope.plan,
        async (path) =>
          (await getRuntimeGitChildCheckoutStatus(scope.context, path, signal)).entries,
        signal
      ).then((rows) => {
        if (!signal.aborted) {
          setResult({ scope, rows })
        }
      })
    }
    refresh()
    const unsubscribe = onGitStatusRead((worktree, retained) => {
      if (worktree === id && retained) {
        refresh()
      }
    })
    return () => {
      controller?.abort()
      unsubscribe()
    }
  }, [scope, id, rootEntries])
  return useMemo(
    () => explorerStatusEntries(rootEntries, result?.scope === scope ? result.rows : undefined),
    [scope, rootEntries, result]
  )
}
