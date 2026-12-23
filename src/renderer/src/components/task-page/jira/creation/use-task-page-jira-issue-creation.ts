import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import type { TaskPageLinearIssueCreationModel } from '../../linear/creation/use-task-page-linear-issue-creation'
import { useCallback } from 'react'
import {
  buildJiraCreateSubmission,
  hasJiraAssigneeCreateField
} from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { jiraCreateIssue } from '@/runtime/jira/runtime-jira-user-fields-client'
import { jiraGetIssue } from '@/runtime/jira/runtime-jira-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function useTaskPageJiraIssueCreation(model: TaskPageLinearIssueCreationModel) {
  const {
    settings,
    providerRuntimeContextKey,
    providerRuntimeContextKeyRef,
    jiraTaskSourceContext,
    setSelectedJiraIssue,
    setJiraIssues,
    setJiraRefreshNonce,
    setNewJiraIssueOpen,
    newJiraIssueTitle,
    setNewJiraIssueTitle,
    newJiraIssueBody,
    setNewJiraIssueBody,
    newJiraIssueSubmitting,
    setNewJiraIssueSubmitting,
    jiraCreateFields,
    jiraCreateFieldsLoading,
    newJiraIssueCustomFieldValues,
    setNewJiraIssueCustomFieldValues,
    newJiraIssueAssignee,
    setNewJiraIssueAssignee,
    discardNewJiraIssueDraft,
    newJiraIssueTargetProject,
    newJiraIssueTargetType,
    visibleJiraCreateFields,
    hasMissingJiraCreateField
  } = model
  const handleCreateNewJiraIssue = useCallback(async (): Promise<void> => {
    if (!newJiraIssueTargetProject || !newJiraIssueTargetType) {
      return
    }
    const title = newJiraIssueTitle.trim()
    if (!title || newJiraIssueSubmitting || hasMissingJiraCreateField || jiraCreateFieldsLoading) {
      return
    }
    const { customFields, userFieldKeys } = buildJiraCreateSubmission(
      visibleJiraCreateFields,
      newJiraIssueCustomFieldValues,
      // Send assignee only when Jira’s create screen accepts that field.
      hasJiraAssigneeCreateField(jiraCreateFields) ? newJiraIssueAssignee?.accountId : undefined
    )
    setNewJiraIssueSubmitting(true)
    const submitProviderRuntimeContextKey = providerRuntimeContextKey
    try {
      const result = await jiraCreateIssue(jiraTaskSourceContext ?? defaultScopeSource(settings), {
        siteId: newJiraIssueTargetProject.siteId,
        projectId: newJiraIssueTargetProject.id,
        issueTypeId: newJiraIssueTargetType.id,
        title,
        description: newJiraIssueBody || undefined,
        customFields,
        userFieldKeys
      })
      if (submitProviderRuntimeContextKey !== providerRuntimeContextKeyRef.current) {
        return
      }
      if (!result.ok) {
        toast.error(
          taskProviderErrorMessage(result) ||
            translate('auto.components.TaskPage.aec5feeb69', 'Failed to create Jira issue.')
        )
        return
      }
      toast.success(
        translate('auto.components.TaskPage.cb98f0350c', 'Created {{value0}}', {
          value0: result.key
        }),
        {
          action: result.url
            ? {
                label: translate('auto.components.TaskPage.9c57663908', 'View'),
                onClick: () => openAppHttpLink(result.url)
              }
            : undefined
        }
      )
      discardNewJiraIssueDraft()
      setNewJiraIssueOpen(false)
      setNewJiraIssueTitle('')
      setNewJiraIssueBody('')
      setNewJiraIssueCustomFieldValues({})
      setNewJiraIssueAssignee(null)
      setJiraRefreshNonce((n) => n + 1)
      void jiraGetIssue(
        jiraTaskSourceContext ?? defaultScopeSource(settings),
        result.key,
        newJiraIssueTargetProject.siteId
      )
        .then((full) => {
          if (submitProviderRuntimeContextKey !== providerRuntimeContextKeyRef.current) {
            return
          }
          if (full) {
            // Why: list cache may still be fresh after create; insert the new row locally before selecting so the inspector stays open.
            setJiraIssues((prev) =>
              prev.some((issue) => issue.key === full.key && issue.siteId === full.siteId)
                ? prev
                : [full, ...prev]
            )
            setSelectedJiraIssue(full)
          }
        })
        .catch(() => {})
    } catch (error) {
      if (submitProviderRuntimeContextKey === providerRuntimeContextKeyRef.current) {
        toast.error(
          error instanceof Error
            ? taskProviderErrorText(error.message)
            : translate('auto.components.TaskPage.aec5feeb69', 'Failed to create Jira issue.')
        )
      }
    } finally {
      if (submitProviderRuntimeContextKey === providerRuntimeContextKeyRef.current) {
        setNewJiraIssueSubmitting(false)
      }
    }
  }, [
    hasMissingJiraCreateField,
    jiraCreateFields,
    jiraCreateFieldsLoading,
    newJiraIssueAssignee,
    newJiraIssueBody,
    newJiraIssueCustomFieldValues,
    newJiraIssueSubmitting,
    newJiraIssueTargetProject,
    newJiraIssueTargetType,
    newJiraIssueTitle,
    providerRuntimeContextKey,
    jiraTaskSourceContext,
    settings,
    setSelectedJiraIssue,
    visibleJiraCreateFields,
    discardNewJiraIssueDraft,
    setJiraIssues,
    setJiraRefreshNonce,
    providerRuntimeContextKeyRef,
    setNewJiraIssueOpen,
    setNewJiraIssueTitle,
    setNewJiraIssueBody,
    setNewJiraIssueCustomFieldValues,
    setNewJiraIssueAssignee,
    setNewJiraIssueSubmitting
  ])
  const nextModel = model as typeof model & {
    handleCreateNewJiraIssue: typeof handleCreateNewJiraIssue
  }
  nextModel.handleCreateNewJiraIssue = handleCreateNewJiraIssue
  return nextModel
}
export type TaskPageJiraIssueCreationModel = ReturnType<typeof useTaskPageJiraIssueCreation>
