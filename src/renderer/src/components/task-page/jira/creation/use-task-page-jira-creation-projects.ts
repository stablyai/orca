import type { TaskPageGroups } from '../../task-page-groups'
import { useJiraCreateAssignee } from './use-jira-create-assignee'
import React, { useCallback, useEffect, useMemo } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

import { filterJiraProjectPickerProjects } from '@/components/task-page/jira/project-selection/jira-project-picker-filter'
import {
  hasValidJiraCreateFieldValue,
  isVisibleJiraCreateField
} from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import {
  jiraProjectDisplayLabelComparator,
  getJiraProjectSelectionKey
} from '@/components/task-page/jira/task-page-jira-project-selection'

import { useIntlLocale } from '@/i18n/use-translate'

export function useTaskPageJiraCreationProjects(
  groups: Pick<
    TaskPageGroups,
    'providerStatus' | 'accountScope' | 'jiraProjectList' | 'jiraCreateOptions' | 'newJiraIssue'
  >
) {
  const intlLocale = useIntlLocale()
  const { selectedJiraSiteId } = groups.accountScope
  const { availableJiraProjects } = groups.jiraProjectList
  const { availableJiraIssueTypes, jiraCreateFields } = groups.jiraCreateOptions
  const {
    newJiraIssueCustomFieldValues,
    newJiraIssueProjectComboboxOpen,
    newJiraIssueProjectId,
    newJiraIssueProjectQuery,
    newJiraIssueProjectSearchInputRef,
    newJiraIssueTypeId,
    setNewJiraIssueProjectComboboxOpen,
    setNewJiraIssueProjectCommandValue,
    setNewJiraIssueProjectId,
    setNewJiraIssueProjectQuery,
    setNewJiraIssueTypeId
  } = groups.newJiraIssue
  const includeJiraSiteNameInProjectLabel = selectedJiraSiteId === 'all'
  const languageRevision = useUiLanguageRevision()
  const sortedAvailableJiraProjects = useMemo(
    () =>
      [...availableJiraProjects].sort(
        jiraProjectDisplayLabelComparator(includeJiraSiteNameInProjectLabel, intlLocale)
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the comparator collates in the UI language.
    [availableJiraProjects, includeJiraSiteNameInProjectLabel, languageRevision, intlLocale]
  )
  const filteredNewJiraIssueProjects = useMemo(() => {
    return filterJiraProjectPickerProjects({
      projects: sortedAvailableJiraProjects,
      query: newJiraIssueProjectQuery,
      includeSiteName: includeJiraSiteNameInProjectLabel
    })
  }, [includeJiraSiteNameInProjectLabel, newJiraIssueProjectQuery, sortedAvailableJiraProjects])
  const newJiraIssueTargetProject = useMemo(
    () =>
      sortedAvailableJiraProjects.find(
        (project) => getJiraProjectSelectionKey(project) === newJiraIssueProjectId
      ) ??
      sortedAvailableJiraProjects[0] ??
      null,
    [newJiraIssueProjectId, sortedAvailableJiraProjects]
  )
  const newJiraIssueTargetProjectSelectionKey = newJiraIssueTargetProject
    ? getJiraProjectSelectionKey(newJiraIssueTargetProject)
    : ''
  const { newJiraIssueAssignee, setNewJiraIssueAssignee } = useJiraCreateAssignee(
    groups.providerStatus.providerRuntimeContextKey,
    newJiraIssueTargetProjectSelectionKey
  )
  const newJiraIssueTargetType = useMemo(
    () =>
      availableJiraIssueTypes.find((issueType) => issueType.id === newJiraIssueTypeId) ??
      availableJiraIssueTypes[0] ??
      null,
    [availableJiraIssueTypes, newJiraIssueTypeId]
  )
  const visibleJiraCreateFields = useMemo(
    () => jiraCreateFields.filter(isVisibleJiraCreateField),
    [jiraCreateFields]
  )
  const hasMissingJiraCreateField = useMemo(
    () =>
      visibleJiraCreateFields.some(
        (field) =>
          !hasValidJiraCreateFieldValue(field, newJiraIssueCustomFieldValues[field.key] ?? '')
      ),
    [newJiraIssueCustomFieldValues, visibleJiraCreateFields]
  )
  useEffect(() => {
    if (!newJiraIssueProjectComboboxOpen) {
      return
    }
    const frame = requestAnimationFrame(() => {
      const input = newJiraIssueProjectSearchInputRef.current
      if (!input) {
        return
      }
      input.focus()
      const end = input.value.length
      input.setSelectionRange(end, end)
    })
    return () => cancelAnimationFrame(frame)
  }, [newJiraIssueProjectComboboxOpen, newJiraIssueProjectSearchInputRef])
  const handleNewJiraIssueProjectComboboxOpenChange = useCallback(
    (open: boolean) => {
      setNewJiraIssueProjectComboboxOpen(open)
      if (open) {
        setNewJiraIssueProjectCommandValue(newJiraIssueTargetProjectSelectionKey)
        return
      }
      setNewJiraIssueProjectQuery('')
    },
    [
      newJiraIssueTargetProjectSelectionKey,
      setNewJiraIssueProjectComboboxOpen,
      setNewJiraIssueProjectCommandValue,
      setNewJiraIssueProjectQuery
    ]
  )
  const handleNewJiraIssueProjectSelect = useCallback(
    (selectionKey: string) => {
      setNewJiraIssueProjectId(selectionKey)
      setNewJiraIssueTypeId(null)
      setNewJiraIssueProjectCommandValue(selectionKey)
      setNewJiraIssueProjectComboboxOpen(false)
      setNewJiraIssueProjectQuery('')
    },
    [
      setNewJiraIssueProjectComboboxOpen,
      setNewJiraIssueProjectCommandValue,
      setNewJiraIssueProjectId,
      setNewJiraIssueProjectQuery,
      setNewJiraIssueTypeId
    ]
  )
  const handleNewJiraIssueProjectTriggerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (newJiraIssueProjectComboboxOpen) {
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setNewJiraIssueProjectCommandValue(newJiraIssueTargetProjectSelectionKey)
        setNewJiraIssueProjectComboboxOpen(true)
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (event.key.length === 1 && /\S/.test(event.key)) {
        event.preventDefault()
        setNewJiraIssueProjectCommandValue(newJiraIssueTargetProjectSelectionKey)
        setNewJiraIssueProjectQuery(event.key)
        setNewJiraIssueProjectComboboxOpen(true)
      }
    },
    [
      newJiraIssueProjectComboboxOpen,
      newJiraIssueTargetProjectSelectionKey,
      setNewJiraIssueProjectComboboxOpen,
      setNewJiraIssueProjectCommandValue,
      setNewJiraIssueProjectQuery
    ]
  )
  return {
    includeJiraSiteNameInProjectLabel,
    sortedAvailableJiraProjects,
    filteredNewJiraIssueProjects,
    newJiraIssueTargetProject,
    newJiraIssueTargetProjectSelectionKey,
    newJiraIssueTargetType,
    visibleJiraCreateFields,
    hasMissingJiraCreateField,
    handleNewJiraIssueProjectComboboxOpenChange,
    handleNewJiraIssueProjectSelect,
    handleNewJiraIssueProjectTriggerKeyDown,
    newJiraIssueAssignee,
    setNewJiraIssueAssignee
  }
}
