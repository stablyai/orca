import React from 'react'
import type { Translate } from '@/i18n/use-translate'
import { JiraProjectPicker } from '../../task-page/jira/project-selection/jira-project-picker'
import { LinearWorkspacePicker } from '../../task-page/source-selection/linear-workspace-picker'
import { SmartWorkspaceSourceResultList } from '../source-search/SmartWorkspaceSourceResultList'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

export function SmartWorkspaceSourceResults({
  controller,
  t
}: {
  controller: SmartWorkspaceNameFieldController
  t: Translate
}): React.JSX.Element {
  const { disabled, localInputRef, mode } = controller
  return (
    <>
      {mode === 'jira' ? (
        <div
          className="flex min-w-0 shrink-0 items-center border-b border-border/40 px-2 py-1.5"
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
          className="flex min-w-0 shrink-0 items-center border-b border-border/40 px-2 py-1.5"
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
        model={controller}
        onSelect={controller.handleSelect}
      />
    </>
  )
}
