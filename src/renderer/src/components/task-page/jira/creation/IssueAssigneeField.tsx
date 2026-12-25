import type { TaskPageGroups } from '../../task-page-groups'
import { useCallback } from 'react'
import { getJiraSelfUser } from '@/components/task-page/jira/project-selection/jira-self-user'
import {
  JiraUserPicker,
  type JiraUserPickerFixedOption
} from '@/components/task-page/jira/issue-workspace/jira-user-picker'
import { hasJiraAssigneeCreateField } from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { getJiraProjectSelectionKey } from '@/components/task-page/jira/task-page-jira-project-selection'
import { jiraListAssignableUsersForProject } from '@/runtime/jira/runtime-jira-user-fields-client'
import { useTranslate } from '@/i18n/use-translate'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'

export function TaskPageJiraIssueAssigneeField({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'sourceHosts'
    | 'jiraCreateOptions'
    | 'newJiraIssue'
    | 'newJiraIssueTarget'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const { settings } = groups.taskPage
  const { jiraStatus } = groups.providerStatus
  const { jiraTaskSourceContext } = groups.sourceHosts
  const { jiraCreateFields } = groups.jiraCreateOptions
  const { newJiraIssueSubmitting } = groups.newJiraIssue
  const { newJiraIssueTargetProject, newJiraIssueAssignee, setNewJiraIssueAssignee } =
    groups.newJiraIssueTarget
  const providerSettings = jiraTaskSourceContext ?? defaultScopeSource(settings)
  const projectKey = newJiraIssueTargetProject?.key
  const projectSiteId = newJiraIssueTargetProject?.siteId
  const searchAssignableUsers = useCallback(
    (query: string) =>
      projectKey
        ? jiraListAssignableUsersForProject(providerSettings, projectKey, query, projectSiteId)
        : Promise.resolve([]),
    [projectKey, projectSiteId, providerSettings]
  )
  if (!hasJiraAssigneeCreateField(jiraCreateFields)) {
    return null
  }
  const selfUser = groups.providerStatus.jiraStatusCurrent
    ? getJiraSelfUser(jiraStatus, projectSiteId ?? null)
    : null
  const assigneeLabel = t('components.jiraIssueAssigneeField.label', 'Assignee')
  const automaticLabel = t('components.jiraIssueAssigneeField.automatic', 'Automatic')
  const fixedOptions: JiraUserPickerFixedOption[] = [
    {
      key: 'automatic',
      label: automaticLabel,
      onSelect: () => setNewJiraIssueAssignee(null)
    },
    ...(selfUser
      ? [
          {
            key: 'self',
            label: t('components.jiraIssueAssigneeField.assignToMe', 'Assign to me ({{name}})', {
              name: selfUser.displayName
            }),
            onSelect: () => setNewJiraIssueAssignee(selfUser)
          }
        ]
      : [])
  ]
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-1">
        <label className="text-[11px] font-medium text-muted-foreground">{assigneeLabel}</label>
        <JiraUserPicker
          // Cached candidates belong to one provider, project, and site.
          key={JSON.stringify([
            groups.providerStatus.providerRuntimeContextKey,
            newJiraIssueTargetProject
              ? getJiraProjectSelectionKey(newJiraIssueTargetProject)
              : 'no-project'
          ])}
          providerSettings={providerSettings}
          siteId={projectSiteId ?? undefined}
          value={newJiraIssueAssignee ? newJiraIssueAssignee.accountId : automaticLabel}
          selectedUser={newJiraIssueAssignee}
          onSelect={(user) => setNewJiraIssueAssignee(user)}
          disabled={newJiraIssueSubmitting}
          label={assigneeLabel}
          fixedOptions={fixedOptions}
          searchUsers={searchAssignableUsers}
        />
      </div>
    </div>
  )
}
