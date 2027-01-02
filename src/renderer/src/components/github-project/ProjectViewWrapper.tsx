import React, { useCallback, useMemo } from 'react'
import GitHubItemDialog from '@/components/github-item-dialog/open-dialog/github-item-dialog'
import { launchWorkItemDirect } from '@/lib/workspace/creation/work-item/launch-work-item-direct'
import { resolveGitHubWorkItemDirectStartRepoId } from '@/lib/work-items/github/github-issue-start-target'
import { useAppStore } from '@/store/index'
import { projectViewCacheKeyTarget } from '@/store/github/cache/cache-identity'
import { useTranslate } from '@/i18n/use-translate'
import ProjectViewList from './table/ProjectViewList'
import ProjectBoard from './board/ProjectBoard'
import ProjectRoadmap from './roadmap/ProjectRoadmap'
import ProjectItemSlugDialog from './slug-dialog/ProjectItemSlugDialog'
import { ProjectMissingRepoDialog } from './row-actions/ProjectMissingRepoDialog'
import { ProjectViewToolbar } from './view/ProjectViewToolbar'
import {
  ProjectTableSkeleton,
  ProjectViewErrorState,
  ProjectViewTabStrip
} from './view/ProjectViewStates'
import { projectDialogRepoLabel } from './row-actions/project-dialog-state'
import { useProjectRowActions } from './row-actions/useProjectRowActions'
import { useProjectViewTable } from './view/useProjectViewTable'
import type {
  GitHubProjectFieldMutationValue,
  GitHubProjectRow
} from '#shared/github/projects/project-types'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'

type Props = {
  selectedRepoIds: ReadonlySet<string>
  /** Row-less source host (shared with Linear and Jira): the board, picker and unmatched rows read from it. */
  sourceHostId: ExecutionHostId
}

export default function ProjectViewWrapper({
  selectedRepoIds,
  sourceHostId
}: Props): React.JSX.Element {
  const sourceTarget = useMemo(
    () => taskSourceRuntimeTarget({ hostId: sourceHostId }),
    [sourceHostId]
  )
  const tableState = useProjectViewTable(selectedRepoIds, sourceTarget)
  const activeViewId = tableState.viewId ?? tableState.table?.selectedView.id ?? null
  const rowActions = useProjectRowActions({
    table: tableState.table,
    viewId: activeViewId,
    currentCacheKey: tableState.currentCacheKey,
    selectedRepoIds
  })
  const addRepo = appStoreActions.addRepo
  const slugOrigin = rowActions.missingDialogs.slugDialog?.origin ?? null
  const slugCacheKey = slugOrigin?.cacheKey ?? null
  // Why: an open dialog keeps writing to the host its row was loaded from, even if the board's source moves.
  const slugSourceTarget = useMemo(
    () => (slugCacheKey ? projectViewCacheKeyTarget(slugCacheKey) : null),
    [slugCacheKey]
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ProjectViewToolbar tableState={tableState} />
      {tableState.activeProject ? (
        <ProjectViewTabStrip
          views={tableState.views}
          activeViewId={tableState.viewId ?? null}
          onPick={(viewId) => void tableState.switchView(viewId)}
        />
      ) : null}
      <ProjectViewBody
        tableState={tableState}
        rowActions={rowActions}
        selectedRepoIds={selectedRepoIds}
      />
      <ProjectItemSlugDialog
        projectOrigin={slugOrigin}
        sourceTarget={slugSourceTarget ?? tableState.sourceTarget}
        onClose={() => rowActions.setSlugDialog(null)}
      />
      <ProjectMissingRepoDialog
        missingRepo={rowActions.missingDialogs.repoNotInOrca}
        onClose={() => rowActions.setRepoNotInOrca(null)}
        onAddRepo={addRepo}
      />
    </div>
  )
}

function ProjectViewBody({
  tableState,
  rowActions,
  selectedRepoIds
}: {
  tableState: ReturnType<typeof useProjectViewTable>
  rowActions: ReturnType<typeof useProjectRowActions>
  selectedRepoIds: ReadonlySet<string>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { activeProject, error, loading, table, viewId, views, visibleTable } = tableState
  // Keep the board's document drop subscription stable across wrapper renders.
  const { editField } = rowActions
  const onEditField = useCallback(
    (row: GitHubProjectRow, fieldId: string, value: GitHubProjectFieldMutationValue | null) =>
      void editField(row, fieldId, value),
    [editField]
  )
  if (!activeProject) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        {t(
          'auto.components.github.project.ProjectViewWrapper.512fc171d6',
          'Choose a project to get started.'
        )}
      </div>
    )
  }
  if (loading && !table) {
    return <ProjectTableSkeleton />
  }
  if (error) {
    return (
      <ProjectViewErrorState
        error={error.error}
        totalCount={error.totalCount}
        host={activeProject.host}
        onOpenInGitHub={() => {
          // A failed first load has no table to take the address from.
          const ownerPath = `${activeProject.ownerType === 'organization' ? 'orgs' : 'users'}/${activeProject.owner}`
          const projectUrl =
            table?.project.url ??
            `https://${githubProjectHost(activeProject.host)}/${ownerPath}/projects/${activeProject.number}`
          const viewNumber =
            table?.selectedView.number ?? views.find((view) => view.id === viewId)?.number
          openAppHttpLink(
            viewNumber === undefined ? projectUrl : `${projectUrl}/views/${viewNumber}`
          )
        }}
      />
    )
  }
  if (visibleTable && rowActions.resolvedDialogRepoItem) {
    const dialogItem = rowActions.resolvedDialogRepoItem
    return (
      <GitHubItemDialog
        workItem={dialogItem.workItem}
        repoPath={dialogItem.repoPath}
        repoId={dialogItem.repoId}
        sourceContext={rowActions.dialogSourceContext}
        projectOrigin={dialogItem.origin}
        openAct={dialogItem.openAct}
        repoLabel={projectDialogRepoLabel(dialogItem.origin, selectedRepoIds)}
        backLabel={t(
          'auto.components.github.project.ProjectViewWrapper.1aa7c952b9',
          'Project view'
        )}
        onUse={(item) => {
          rowActions.setDialogRepoItem(null)
          const state = useAppStore.getState()
          const targetRepoId = resolveGitHubWorkItemDirectStartRepoId({
            item: { ...item, repoId: dialogItem.workItem.repoId },
            repos: state.repos,
            projectHostSetups: state.projectHostSetups,
            settings: state.settings,
            hostFactsState: state
          })
          // Project actions start work immediately; TaskPage’s background creation flow does not apply.
          void launchWorkItemDirect({
            item,
            repoId: targetRepoId,
            launchSource: 'task_page',
            telemetrySource: 'sidebar',
            openModalFallback: () => {
              if (item.url) {
                openAppHttpLink(item.url)
              }
            }
          })
        }}
        onClose={() => rowActions.setDialogRepoItem(null)}
      />
    )
  }
  if (!visibleTable) {
    return null
  }
  const list = (
    <ProjectViewList
      table={visibleTable}
      onOpenDialog={rowActions.openDialog}
      onEditField={onEditField}
      onEditAssignees={(row, add, remove) => void rowActions.editAssignees(row, add, remove)}
      onEditLabels={(row, add, remove) => void rowActions.editLabels(row, add, remove)}
      onEditIssueType={(row, issueType) => void rowActions.editIssueType(row, issueType)}
      onOpenInBrowser={(row) => {
        if (row.content.url) {
          openAppHttpLink(row.content.url)
        }
      }}
      onStartWork={rowActions.startWork}
      sourceTarget={tableState.sourceTarget}
    />
  )
  if (visibleTable.selectedView.layout === 'ROADMAP_LAYOUT') {
    return (
      <ProjectRoadmap table={visibleTable} onOpenDialog={rowActions.openDialog} fallback={list} />
    )
  }
  if (visibleTable.selectedView.layout === 'BOARD_LAYOUT') {
    return (
      <ProjectBoard
        table={visibleTable}
        onOpenDialog={rowActions.openDialog}
        onEditField={onEditField}
        fallback={list}
      />
    )
  }
  return list
}
