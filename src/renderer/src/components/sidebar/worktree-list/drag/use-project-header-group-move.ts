import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { isProjectGroupJoinableFromCatalog } from '@/store/project-groups/project-group-owner-routing'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { RenderRow } from '../listing/render-row'
import {
  getHostSectionIdByRowIndex,
  getProjectGroupAncestorsByRowIndex
} from './project-group-drop-target'
import { getProjectHeaderTwins, type ProjectHeaderGroupMove } from './project-header-group-move'
import {
  moveProjectTwinsTogether,
  notifyProjectTwinMoveFailed,
  restoreProjectTwins,
  type MoveProjectToGroup
} from './project-twin-group-move'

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
    /** Previewed move that resolves with whether the host saved it. */
    moveProject: MoveProjectToGroup
    onCommitRootProjectOrder: (
      visibleKeys: readonly string[],
      draggedKey: string,
      dropIndex: number,
      onFailed: () => Promise<void>
    ) => Promise<boolean>
  }
): ProjectHeaderGroupMove | undefined {
  const { renderRows, sidebarRepoHeaderIdsByBucket, moveProject, onCommitRootProjectOrder } = args
  const rowIndexes = useMemo(
    () =>
      enabled
        ? {
            ancestorsByRowIndex: getProjectGroupAncestorsByRowIndex(renderRows),
            hostIdByRowIndex: getHostSectionIdByRowIndex(renderRows)
          }
        : undefined,
    [enabled, renderRows]
  )
  return useMemo(() => {
    if (!rowIndexes) {
      return undefined
    }
    return {
      rows: renderRows,
      ...rowIndexes,
      sidebarRepoHeaderIdsByBucket,
      canDropInto: (repo, groupId) => {
        const { repos, projectGroups } = useAppStore.getState()
        return (
          projectGroups.some((group) => group.id === groupId) &&
          getProjectHeaderTwins(repos, repo).every((twin) =>
            canProjectJoinGroup(projectGroups, twin, groupId)
          )
        )
      },
      onCommitMove: (twins, { groupId, order, rootOrder }) => {
        void moveProjectTwinsTogether({
          twins,
          groupId,
          order,
          move: moveProject,
          getState: useAppStore.getState
        }).then((moved) => {
          const projectId = twins[0]?.id
          if (!moved || !projectId || !rootOrder) {
            return
          }
          // An ungrouped project the host could not place would sit at a slot nobody chose.
          void onCommitRootProjectOrder(
            rootOrder.visibleKeys,
            `repo:${projectId}`,
            rootOrder.dropIndex,
            async () => {
              const restored = await restoreProjectTwins(
                twins,
                { groupId: null },
                useAppStore.getState
              )
              if (!restored.every(Boolean)) {
                notifyProjectTwinMoveFailed(restored)
              }
            }
          )
        })
      }
    }
  }, [moveProject, onCommitRootProjectOrder, renderRows, rowIndexes, sidebarRepoHeaderIdsByBucket])
}
