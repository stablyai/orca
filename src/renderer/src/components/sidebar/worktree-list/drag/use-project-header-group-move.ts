import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RenderRow } from '../listing/render-row'
import { getProjectGroupAncestorsByRowIndex } from './project-group-drop-target'
import type { ProjectHeaderGroupMove } from './project-header-group-move'

export function useProjectHeaderGroupMove(
  enabled: boolean,
  args: {
    renderRows: readonly RenderRow[]
    sidebarRepoHeaderIdsByBucket: ReadonlyMap<string, readonly string[]>
    projectGroupOwnerHostIdByGroupId: ReadonlyMap<string, ExecutionHostId | null>
    onCommitRootProjectOrder: (
      visibleKeys: readonly string[],
      draggedKey: string,
      dropIndex: number
    ) => void
    onScrollIntent: () => void
  }
): ProjectHeaderGroupMove | undefined {
  const {
    renderRows,
    sidebarRepoHeaderIdsByBucket,
    projectGroupOwnerHostIdByGroupId,
    onCommitRootProjectOrder,
    onScrollIntent
  } = args
  const ancestorsByRowIndex = useMemo(
    () => (enabled ? getProjectGroupAncestorsByRowIndex(renderRows) : []),
    [enabled, renderRows]
  )
  return useMemo(() => {
    if (!enabled) {
      return undefined
    }
    return {
      rows: renderRows,
      ancestorsByRowIndex,
      sidebarRepoHeaderIdsByBucket,
      // Why: groups are host-owned; a project can only join one on its own host.
      canDropInto: (repo, groupId) =>
        projectGroupOwnerHostIdByGroupId.get(groupId) === getRepoExecutionHostId(repo),
      onCommitUngroup: (repo, rootOrder) => {
        onScrollIntent()
        const { moveProjectToGroup } = useAppStore.getState()
        void moveProjectToGroup(repo, null).then((moved) => {
          if (moved && rootOrder) {
            onCommitRootProjectOrder(rootOrder.visibleKeys, `repo:${repo.id}`, rootOrder.dropIndex)
          }
        })
      }
    }
  }, [
    ancestorsByRowIndex,
    enabled,
    onCommitRootProjectOrder,
    onScrollIntent,
    projectGroupOwnerHostIdByGroupId,
    renderRows,
    sidebarRepoHeaderIdsByBucket
  ])
}
