import type { TaskPageGroups } from '../../task-page-groups'
import { useState, useRef, useEffect } from 'react'
import type { JiraIssueType, JiraCreateField } from '../../../../../../shared/jira/jira-types'
import { useTaskCreationDraftRetention } from '@/components/task-page/creation/use-task-creation-draft-retention'
import { writeNewJiraIssueDraft } from '../../task-page-draft-storage'
export function useTaskPageJiraCreationState(
  groups: Pick<TaskPageGroups, 'providerStatus' | 'newLinearIssue'>
) {
  const { providerRuntimeContextKey } = groups.providerStatus
  const {
    newLinearIssueOpen,
    resetNewLinearIssue,
    setNewLinearIssueProjects,
    setNewLinearIssueProjectsLoading
  } = groups.newLinearIssue
  const [newJiraIssueOpen, setNewJiraIssueOpen] = useState(false)
  const [newJiraIssueTitle, setNewJiraIssueTitle] = useState('')
  const [newJiraIssueBody, setNewJiraIssueBody] = useState('')
  const [newJiraIssueProjectId, setNewJiraIssueProjectId] = useState<string | null>(null)
  const [newJiraIssueProjectComboboxOpen, setNewJiraIssueProjectComboboxOpen] = useState(false)
  const [newJiraIssueProjectQuery, setNewJiraIssueProjectQuery] = useState('')
  const [newJiraIssueProjectCommandValue, setNewJiraIssueProjectCommandValue] = useState('')
  const [newJiraIssueTypeId, setNewJiraIssueTypeId] = useState<string | null>(null)
  const [newJiraIssueSubmitting, setNewJiraIssueSubmitting] = useState(false)
  const newJiraIssueProjectSearchInputRef = useRef<HTMLInputElement | null>(null)
  const [availableJiraIssueTypes, setAvailableJiraIssueTypes] = useState<JiraIssueType[]>([])
  const [jiraIssueTypesLoading, setJiraIssueTypesLoading] = useState(false)
  const [jiraCreateFields, setJiraCreateFields] = useState<JiraCreateField[]>([])
  const [jiraCreateFieldsLoading, setJiraCreateFieldsLoading] = useState(false)
  const [jiraCreateFieldsError, setJiraCreateFieldsError] = useState<string | null>(null)
  const [jiraCreateFieldsRetryNonce, setJiraCreateFieldsRetryNonce] = useState(0)
  const [newJiraIssueCustomFieldValues, setNewJiraIssueCustomFieldValues] = useState<
    Record<string, string>
  >({})
  const discardNewJiraIssueDraft = useTaskCreationDraftRetention({
    open: newJiraIssueOpen,
    draft: {
      title: newJiraIssueTitle,
      body: newJiraIssueBody
    },
    writeDraft: writeNewJiraIssueDraft
  })
  const previousProviderRuntimeContextKeyRef = useRef(providerRuntimeContextKey)
  // Why: provider changes must clear dependent composer state before stale values can be submitted.
  useEffect(() => {
    if (previousProviderRuntimeContextKeyRef.current === providerRuntimeContextKey) {
      return
    }
    previousProviderRuntimeContextKeyRef.current = providerRuntimeContextKey
    resetNewLinearIssue()
    if (newLinearIssueOpen) {
      setNewLinearIssueProjects([])
      setNewLinearIssueProjectsLoading(false)
    }
    if (newJiraIssueOpen) {
      setNewJiraIssueOpen(false)
      setNewJiraIssueTitle('')
      setNewJiraIssueBody('')
      setNewJiraIssueProjectId(null)
      setNewJiraIssueProjectComboboxOpen(false)
      setNewJiraIssueProjectQuery('')
      setNewJiraIssueProjectCommandValue('')
      setNewJiraIssueTypeId(null)
      setAvailableJiraIssueTypes([])
      setJiraIssueTypesLoading(false)
      setJiraCreateFields([])
      setJiraCreateFieldsLoading(false)
      setJiraCreateFieldsError(null)
      setNewJiraIssueCustomFieldValues({})
      setNewJiraIssueSubmitting(false)
    }
  }, [
    newJiraIssueOpen,
    newLinearIssueOpen,
    resetNewLinearIssue,
    providerRuntimeContextKey,
    setNewLinearIssueProjectsLoading,
    setNewLinearIssueProjects
  ])
  return {
    jiraCreateOptions: {
      availableJiraIssueTypes,
      setAvailableJiraIssueTypes,
      jiraIssueTypesLoading,
      setJiraIssueTypesLoading,
      jiraCreateFields,
      setJiraCreateFields,
      jiraCreateFieldsLoading,
      setJiraCreateFieldsLoading,
      jiraCreateFieldsError,
      setJiraCreateFieldsError,
      jiraCreateFieldsRetryNonce,
      setJiraCreateFieldsRetryNonce
    },
    newJiraIssue: {
      newJiraIssueOpen,
      setNewJiraIssueOpen,
      newJiraIssueTitle,
      setNewJiraIssueTitle,
      newJiraIssueBody,
      setNewJiraIssueBody,
      newJiraIssueProjectId,
      setNewJiraIssueProjectId,
      newJiraIssueProjectComboboxOpen,
      setNewJiraIssueProjectComboboxOpen,
      newJiraIssueProjectQuery,
      setNewJiraIssueProjectQuery,
      newJiraIssueProjectCommandValue,
      setNewJiraIssueProjectCommandValue,
      newJiraIssueTypeId,
      setNewJiraIssueTypeId,
      newJiraIssueSubmitting,
      setNewJiraIssueSubmitting,
      newJiraIssueProjectSearchInputRef,
      newJiraIssueCustomFieldValues,
      setNewJiraIssueCustomFieldValues,
      discardNewJiraIssueDraft
    }
  }
}
