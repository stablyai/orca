import { useRef, useMemo, useState, useEffect, useSyncExternalStore } from 'react'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  createCoalescedPollRunner,
  type CoalescedPollRunner
} from '@/lib/source-control/refresh/coalesced-poll-runner'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getRuntimeGitChildCheckoutStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { onGitStatusRead } from '@/store/slices/editor/git/git-status-read-signal'
import { useWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import {
  checkoutPlan,
  sameCheckoutRows,
  type ExpandedCheckoutFolder,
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
  displayRootPath,
  rootEntries,
  effectiveExpanded,
  rowProjection,
  dirCache
}: {
  worktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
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
    const folders: ExpandedCheckoutFolder[] = []
    for (const path of effectiveExpanded) {
      const dir = dirCache[path]
      const row = rowProjection.getRowByPath(path)
      if (
        path === worktreePath ||
        dir?.outsideProject ||
        row?.outsideProject ||
        (!row?.isDirectory && path !== displayRootPath)
      ) {
        continue
      }
      const relative = row?.relativePath ?? getRelativePathInsideRoot(path, worktreePath)
      if (relative) {
        folders.push({ path: relative, marker: !!dir?.hasGitMarker, paged: !!dir?.more })
      }
    }
    const plan = checkoutPlan(rootEntries, folders)
    return plan && JSON.stringify(plan)
  }, [
    visible,
    worktreeId,
    worktreePath,
    displayRootPath,
    rowProjection,
    effectiveExpanded,
    dirCache,
    rootEntries
  ])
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
  const runner = useRef<CoalescedPollRunner | null>(null)
  useEffect(() => {
    if (!scope) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    let last: CheckoutRows | undefined
    const batch = createCoalescedPollRunner(async () => {
      const rows = await readCheckoutRows(
        scope.plan,
        async (path) =>
          (await getRuntimeGitChildCheckoutStatus(scope.context, path, signal)).entries,
        signal
      )
      if (signal.aborted) {
        return
      }
      if (!rows) {
        batch.dispose()
        setResult(undefined)
        return
      }
      if (!last || !sameCheckoutRows(last, rows)) {
        last = rows
        setResult({ scope, rows })
      }
    })
    runner.current = batch
    const unsubscribe = onGitStatusRead((worktree, retained) => {
      if (worktree === id && retained) {
        batch.run()
      }
    })
    return () => {
      runner.current = null
      batch.dispose()
      controller.abort()
      unsubscribe()
    }
  }, [scope, id])
  useEffect(() => {
    runner.current?.run()
  }, [scope, rootEntries])
  return useMemo(
    () => explorerStatusEntries(rootEntries, result?.scope === scope ? result.rows : undefined),
    [scope, rootEntries, result]
  )
}
