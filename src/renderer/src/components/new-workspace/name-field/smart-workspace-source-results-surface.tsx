import React from 'react'
import type { Translate } from '@/i18n/use-translate'
import { JiraProjectPicker } from '../../task-page/jira/project-selection/jira-project-picker'
import { LinearWorkspacePicker } from '../../task-page/source-selection/linear-workspace-picker'
import { SmartWorkspaceSourceResultList } from '../source-search/SmartWorkspaceSourceResultList'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

export function SmartWorkspaceSourceResults({
  controller,
  t,
  emptyState,
  fillsPanel,
  outdated = false,
  searching = false,
  loadingLabel
}: {
  controller: SmartWorkspaceNameFieldController
  t: Translate
  emptyState?: React.ReactNode
  fillsPanel?: boolean
  /** The rows answer an earlier search, so none of them can be picked. */
  outdated?: boolean
  /** The new search is taking a while, so its progress takes the old rows' place. */
  searching?: boolean
  loadingLabel?: string
}): React.JSX.Element {
  const { disabled, localInputRef, mode } = controller
  // A search that hasn't started yet has found nothing out, so it isn't empty.
  const searchPending =
    Boolean(controller.findsSources) && controller.value.trim() !== controller.debouncedQuery.trim()
  return (
    <>
      {mode === 'jira' ? (
        <div
          className="flex min-w-0 shrink-0 items-center border-b border-border/40 p-1.5"
          onMouseDown={(event) => event.preventDefault()}
        >
          <JiraProjectPicker
            projects={controller.jiraProjectInventory.projects}
            value={controller.jiraProject}
            onChange={controller.setJiraProject}
            label={t('components.jiraProjectPicker.label', 'Jira project')}
            emptyLabel={t('components.jiraProjectPicker.all', 'All Jira projects')}
            disabled={disabled || controller.jiraProjectInventory.loading}
            size="xs"
            returnFocusRef={localInputRef}
          />
        </div>
      ) : mode === 'linear' ? (
        <div
          className="flex min-w-0 shrink-0 items-center border-b border-border/40 p-1.5"
          onMouseDown={(event) => event.preventDefault()}
        >
          <LinearWorkspacePicker
            workspaces={controller.linearStatus.workspaces ?? []}
            value={controller.linearWorkspaceIdOverride}
            onChange={controller.setLinearWorkspaceId}
            disabled={disabled || !controller.linearStatusChecked}
            size="xs"
            returnFocusRef={localInputRef}
          />
        </div>
      ) : null}
      <SmartWorkspaceSourceResultList
        listRef={controller.resultsListRef}
        retryButtonRef={controller.resultsRetryRef}
        returnFocusRef={localInputRef}
        model={
          searching
            ? { ...controller, loading: true, searchResultRows: [] }
            : searchPending
              ? { ...controller, loading: true }
              : controller
        }
        loadingRows={
          loadingLabel
            ? {
                label: loadingLabel,
                replaces: searching ? controller.searchResultRows.length : undefined
              }
            : undefined
        }
        onSelect={(row) => {
          if (!outdated) {
            controller.handleSelect(row)
          }
        }}
        emptyState={emptyState}
        fillsPanel={fillsPanel}
      />
    </>
  )
}
