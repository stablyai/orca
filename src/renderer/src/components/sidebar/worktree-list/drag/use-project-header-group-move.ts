import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { isProjectGroupJoinableFromCatalog } from '@/store/project-groups/project-group-owner-routing'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RenderRow } from '../listing/render-row'
import { getProjectGroupAncestorsByRowIndex } from './project-group-drop-target'
import type { ProjectHeaderGroupMove } from './project-header-group-move'

/** The same rule the store's moveProjectToGroup applies, so a drop is offered only where it saves. */
export function canProjectJoinGroup(
  projectGroups: readonly ProjectGroup[],
  repo: Repo,
  groupId: string
): boolean {
  const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
  return target !== null && isProjectGroupJoinableFromCatalog(projectGroups, groupId, target)
}

export function useProjectHeaderGroupMove(
  enabled: boolean,
  args: {
    renderRows: readonly RenderRow[]
    sidebarRepoHeaderIdsByBucket: ReadonlyMap<string, readonly string[]>
    onCommitRootProjectOrder: (
      visibleKeys: readonly string[],
      draggedKey: string,
      dropIndex: number
    ) => void
    onScrollIntent: () => void
  }
): ProjectHeaderGroupMove | undefined {
  const { renderRows, sidebarRepoHeaderIdsByBucket, onCommitRootProjectOrder, onScrollIntent } =
    args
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
      canDropInto: (repo, groupId) =>
        canProjectJoinGroup(useAppStore.getState().projectGroups, repo, groupId),
      onCommitUngroup: (repo, rootOrder) => {
        onScrollIntent()
        void appStoreActions.moveProjectToGroup(repo, null).then((moved) => {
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
    renderRows,
    sidebarRepoHeaderIdsByBucket
  ])
}
