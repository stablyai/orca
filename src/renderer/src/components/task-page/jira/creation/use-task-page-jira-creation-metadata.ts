import type { TaskPageJiraCreationStateModel } from './use-task-page-jira-creation-state'
import { useEffect } from 'react'
import { jiraListIssueTypes, jiraListCreateFields } from '@/runtime/jira/runtime-jira-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
export function useTaskPageJiraCreationMetadata(model: TaskPageJiraCreationStateModel) {
  const {
    providerRuntimeContextKey,
    jiraConnected,
    jiraTaskSourceContext,
    newJiraIssueOpen,
    setNewJiraIssueTypeId,
    setAvailableJiraIssueTypes,
    setJiraIssueTypesLoading,
    setJiraCreateFields,
    setJiraCreateFieldsLoading,
    setJiraCreateFieldsError,
    setNewJiraIssueCustomFieldValues,
    newJiraIssueTargetProject,
    newJiraIssueTargetType,
    newJiraIssueDescriptionField
  } = model
  // Why: the lists depend on the default host, not on every setting. Keying the effects on the
  // whole settings object reset the chosen issue type and the typed fields on any setting change.
  useEffect(() => {
    if (!newJiraIssueOpen || !jiraConnected || !newJiraIssueTargetProject) {
      setAvailableJiraIssueTypes([])
      setJiraIssueTypesLoading(false)
      return
    }
    let cancelled = false
    setAvailableJiraIssueTypes([])
    setJiraIssueTypesLoading(true)
    void jiraListIssueTypes(
      jiraTaskSourceContext ?? defaultScopeSource(useAppStore.getState().settings),
      newJiraIssueTargetProject.id,
      newJiraIssueTargetProject.siteId
    )
      .then((issueTypes) => {
        if (cancelled) {
          return
        }
        setAvailableJiraIssueTypes(issueTypes)
        setNewJiraIssueTypeId(issueTypes[0]?.id ?? null)
      })
      .catch(() => {
        if (!cancelled) {
          toast.error(
            translate('auto.components.TaskPage.af2a8371de', 'Failed to load Jira issue types.')
          )
        }
      })
      .finally(() => {
        if (!cancelled) {
          setJiraIssueTypesLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    providerRuntimeContextKey,
    jiraConnected,
    newJiraIssueOpen,
    newJiraIssueTargetProject,
    jiraTaskSourceContext,
    setAvailableJiraIssueTypes,
    setJiraIssueTypesLoading,
    setNewJiraIssueTypeId
  ])
  useEffect(() => {
    if (
      !newJiraIssueOpen ||
      !jiraConnected ||
      !newJiraIssueTargetProject ||
      !newJiraIssueTargetType
    ) {
      setJiraCreateFields([])
      setJiraCreateFieldsLoading(false)
      setJiraCreateFieldsError(null)
      setNewJiraIssueCustomFieldValues({})
      return
    }
    let cancelled = false
    setJiraCreateFields([])
    setJiraCreateFieldsLoading(true)
    setJiraCreateFieldsError(null)
    setNewJiraIssueCustomFieldValues({})
    void jiraListCreateFields(
      jiraTaskSourceContext ?? defaultScopeSource(useAppStore.getState().settings),
      newJiraIssueTargetProject.id,
      newJiraIssueTargetType.id,
      newJiraIssueTargetProject.siteId
    )
      .then((fields) => {
        if (!cancelled) {
          setJiraCreateFields(fields)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setJiraCreateFieldsError(
            translate(
              'auto.components.task.page.hooks.use.task.page.jira.create.dialog.jiraRequiredFieldsLoadFailed',
              'Failed to load required Jira fields.'
            )
          )
        }
      })
      .finally(() => {
        if (!cancelled) {
          setJiraCreateFieldsLoading(false)
        }
      })
    return () => {
      // Ignore late responses after the project, issue type, or description mapping changes.
      cancelled = true
    }
  }, [
    providerRuntimeContextKey,
    jiraConnected,
    newJiraIssueOpen,
    newJiraIssueTargetProject,
    newJiraIssueTargetType,
    newJiraIssueDescriptionField,
    jiraTaskSourceContext,
    setNewJiraIssueCustomFieldValues,
    setJiraCreateFieldsLoading,
    setJiraCreateFields,
    setJiraCreateFieldsError
  ])

  // Why: defense-in-depth — keep stale cache rows from leaking across the issue/PR split tabs.
  return model
}
export type TaskPageJiraCreationMetadataModel = ReturnType<typeof useTaskPageJiraCreationMetadata>
