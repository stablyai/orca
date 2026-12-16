import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { GitGraphHistoryController } from '@/components/editor/git-graph/git-graph-history-controller'
import type { GitGraphHistoryView } from '@/components/editor/git-graph/git-graph-history-view'
import { useGitGraphScope } from '@/lib/source-control/graph/git-graph-tab'

const EMPTY_VIEW: GitGraphHistoryView = { loading: false }
const noopRefresh = async () => undefined

/** 独立持有嵌入图谱控制器，避免与完整 Git Graph 标签页共享销毁生命周期。 */
export function useSourceControlGraphHistory(worktreeId: string, enabled: boolean) {
  const [owned, setOwned] = useState<{
    worktreeId: string
    controller: GitGraphHistoryController
  } | null>(null)

  useEffect(() => {
    const next = new GitGraphHistoryController(worktreeId, 'all')
    setOwned({ worktreeId, controller: next })
    return () => next.dispose()
  }, [worktreeId])

  const controller = owned?.worktreeId === worktreeId ? owned.controller : null
  useEffect(() => {
    if (!controller || !enabled) {
      return
    }
    return controller.attach()
  }, [controller, enabled])

  const subscribe = useCallback(
    (listener: () => void) => (controller ? controller.view.subscribe(listener) : () => {}),
    [controller]
  )
  const view = useSyncExternalStore(
    subscribe,
    () => controller?.view.getState() ?? EMPTY_VIEW,
    () => EMPTY_VIEW
  )
  const scope = useGitGraphScope(worktreeId, controller?.executionHostId)
  return {
    ...view,
    scope,
    refresh: controller?.refresh ?? noopRefresh,
    loadMore: controller?.loadMore ?? noopRefresh
  }
}
