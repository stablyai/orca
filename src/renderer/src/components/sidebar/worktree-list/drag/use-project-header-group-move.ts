import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RenderRow } from '../listing/render-row'
import { getProjectGroupAncestorsByRowIndex } from './project-group-drop-target'
import type { ProjectHeaderGroupMove } from './project-header-group-move'
import { canProjectJoinGroupHost } from '@/store/project-groups/project-group-remote-members'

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
      // Why: a project joins its own host's groups, or this client's groups when it lives elsewhere.
      canDropInto: (repo, groupId) =>
        canProjectJoinGroupHost(
          getRepoExecutionHostId(repo),
          projectGroupOwnerHostIdByGroupId.get(groupId)
        ),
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
