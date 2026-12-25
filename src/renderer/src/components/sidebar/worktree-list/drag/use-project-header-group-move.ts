import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { isProjectGroupJoinableFromCatalog } from '@/store/project-groups/project-group-owner-routing'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RenderRow } from '../listing/render-row'
import {
  getHostSectionIdByRowIndex,
  getProjectGroupAncestorsByRowIndex
} from './project-group-drop-target'
import { getProjectHeaderTwins, type ProjectHeaderGroupMove } from './project-header-group-move'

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
        return getProjectHeaderTwins(repos, repo).every((twin) =>
          canProjectJoinGroup(projectGroups, twin, groupId)
        )
      },
      onCommitUngroup: (projects, rootOrder) => {
        onScrollIntent()
        void Promise.all(
          projects.map((project) => appStoreActions.moveProjectToGroup(project, null))
        ).then((moved) => {
          const projectId = projects[0]?.id
          if (projectId && rootOrder && moved.every(Boolean)) {
            onCommitRootProjectOrder(
              rootOrder.visibleKeys,
              `repo:${projectId}`,
              rootOrder.dropIndex
            )
          }
        })
      }
    }
  }, [
    onCommitRootProjectOrder,
    onScrollIntent,
    renderRows,
    rowIndexes,
    sidebarRepoHeaderIdsByBucket
  ])
}
