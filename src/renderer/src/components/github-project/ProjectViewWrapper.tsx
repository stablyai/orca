import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { localTodayAsUtcMidnightMs } from '../../../../shared/github/projects/project-roadmap-timeline'
import ProjectCalendar, { type CalendarNavigation } from './calendar/ProjectCalendar'
import GitHubItemDialog from '@/components/github-item-dialog/open-dialog/github-item-dialog'
import { launchWorkItemDirect } from '@/lib/workspace/creation/work-item/launch-work-item-direct'
import { projectViewCacheKeyTarget } from '@/store/github/cache/cache-identity'
import { useTranslate } from '@/i18n/use-translate'
import ProjectViewList from './table/ProjectViewList'
import ProjectBoard from './board/ProjectBoard'
import ProjectRoadmap from './roadmap/ProjectRoadmap'
import ProjectItemSlugDialog from './slug-dialog/ProjectItemSlugDialog'
import { ProjectMissingRepoDialog } from './row-actions/ProjectMissingRepoDialog'
import { ProjectViewToolbar } from './view/ProjectViewToolbar'
import {
  ProjectItemsEmptyState,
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
} from '../../../../shared/github/projects/project-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
  const rowActions = useProjectRowActions({
    table: tableState.table,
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
          activeViewId={tableState.calendarActive ? null : (tableState.viewId ?? null)}
          calendarActive={tableState.calendarActive}
          onCalendar={tableState.showCalendar}
          onPick={(viewId) => void tableState.switchView(viewId)}
        />
      ) : null}
      <ProjectViewBody
        key={tableState.currentProjectViewKey}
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
  const { activeProject, error, loading, table, visibleTable } = tableState
  const [navigation, setNavigation] = useState<CalendarNavigation>(() => ({
    mode: 'month',
    anchorDay: localTodayAsUtcMidnightMs()
  }))
  const calendarHost = useRef<HTMLDivElement>(null)
  const [origin, setOrigin] = useState<
    { itemId: string; day: number } | { itemId: string; week: string }
  >()
  const dialog = rowActions.resolvedDialogRepoItem
  useLayoutEffect(() => {
    const host = calendarHost.current
    if (!dialog && origin && host) {
      const selector = `[data-calendar-item="${CSS.escape(origin.itemId)}"]`
      const target =
        'week' in origin
          ? host.querySelector<HTMLElement>(`[data-calendar-week="${origin.week}"] ${selector}`)
          : null
      const focusTarget =
        target ??
        host.querySelector<HTMLElement>(selector) ??
        host.querySelector<HTMLElement>('[data-calendar-today]')
      focusTarget?.focus()
    }
  }, [dialog, origin])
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
        onOpenInGitHub={
          table?.project.url && table.selectedView.number && !tableState.calendarActive
            ? () => openAppHttpLink(`${table.project.url}/views/${table.selectedView.number}`)
            : undefined
        }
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
          // Project actions start work immediately; TaskPage’s background creation flow does not apply.
          void launchWorkItemDirect({
            item,
            repoId: dialogItem.workItem.repoId,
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
  if (tableState.calendarActive) {
    if (visibleTable.rows.length === 0) {
      return (
        <ProjectItemsEmptyState
          table={{
            ...visibleTable,
            selectedView: {
              ...visibleTable.selectedView,
              filter: tableState.currentAppliedOverride ?? ''
            }
          }}
        />
      )
    }
    return (
      <RecoverableRenderErrorBoundary
        surface="page"
        boundaryId="github-project-calendar"
        resetKey={tableState.currentCacheKey}
      >
        <div ref={calendarHost} className="flex min-h-0 flex-1 flex-col">
          <ProjectCalendar
            table={visibleTable}
            navigation={navigation}
            onNavigate={setNavigation}
            restoreOverflow={
              origin && 'day' in origin
                ? { ...origin, onRestored: () => setOrigin(undefined) }
                : undefined
            }
            onOpenDialog={(row, button) => {
              const day = button.closest<HTMLElement>('[data-calendar-day]')?.dataset.calendarDay
              const week = button.closest<HTMLElement>('[data-calendar-week]')?.dataset.calendarWeek
              setOrigin(
                day ? { itemId: row.id, day: Number(day) } : { itemId: row.id, week: week ?? '' }
              )
              rowActions.openDialog(row)
            }}
          />
        </div>
      </RecoverableRenderErrorBoundary>
    )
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
