import { useJiraCreateAssignee } from './use-jira-create-assignee'
import React, { useCallback, useEffect, useMemo } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

import { filterJiraProjectPickerProjects } from '@/components/task-page/jira/project-selection/jira-project-picker-filter'
import { isVisibleJiraCreateField } from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import {
  jiraProjectDisplayLabelComparator,
  getJiraProjectSelectionKey
} from '@/components/task-page/jira/task-page-jira-project-selection'

import type { TaskPageJiraCreationStatePreludeModel } from './use-task-page-jira-creation-state'
import { useIntlLocale } from '@/i18n/use-translate'

export function useTaskPageJiraCreationProjects(model: TaskPageJiraCreationStatePreludeModel) {
  const intlLocale = useIntlLocale()
  const {
    availableJiraIssueTypes,
    availableJiraProjects,
    jiraSites,
    jiraCreateFields,
    newJiraIssueBody,
    newJiraIssueCustomFieldValues,
    newJiraIssueProjectComboboxOpen,
    newJiraIssueProjectId,
    newJiraIssueProjectQuery,
    newJiraIssueProjectSearchInputRef,
    newJiraIssueTypeId,
    selectedJiraSiteId,
    setNewJiraIssueProjectComboboxOpen,
    setNewJiraIssueProjectCommandValue,
    setNewJiraIssueProjectId,
    setNewJiraIssueProjectQuery,
    setNewJiraIssueTypeId
  } = model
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
  const newJiraIssueDescriptionField =
    jiraSites.find((site) => site.id === newJiraIssueTargetProject?.siteId)?.descriptionField ??
    'description'
  const { newJiraIssueAssignee, setNewJiraIssueAssignee } = useJiraCreateAssignee(
    model.providerRuntimeContextKey,
    newJiraIssueTargetProjectSelectionKey
  )
  const newJiraIssueTargetType = useMemo(
    () =>
      availableJiraIssueTypes.find((issueType) => issueType.id === newJiraIssueTypeId) ??
      availableJiraIssueTypes[0] ??
      null,
    [availableJiraIssueTypes, newJiraIssueTypeId]
  )
  const visibleJiraCreateFields = useMemo(() => {
    const hasDescriptionMetadata = jiraCreateFields.some(
      (field) => typeof field.isDescription === 'boolean'
    )
    // Only older hosts need the cached site mapping to identify the body field.
    return jiraCreateFields.filter((field) =>
      isVisibleJiraCreateField(field, hasDescriptionMetadata ? null : newJiraIssueDescriptionField)
    )
  }, [jiraCreateFields, newJiraIssueDescriptionField])
  const hasMissingJiraCreateField = useMemo(
    () =>
      (jiraCreateFields.some((field) => field.isDescription && field.required) &&
        !newJiraIssueBody.trim()) ||
      visibleJiraCreateFields.some(
        (field) => !(newJiraIssueCustomFieldValues[field.key] ?? '').trim()
      ),
    [jiraCreateFields, newJiraIssueBody, newJiraIssueCustomFieldValues, visibleJiraCreateFields]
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
  const nextModel = model as typeof model & {
    includeJiraSiteNameInProjectLabel: typeof includeJiraSiteNameInProjectLabel
    sortedAvailableJiraProjects: typeof sortedAvailableJiraProjects
    filteredNewJiraIssueProjects: typeof filteredNewJiraIssueProjects
    newJiraIssueTargetProject: typeof newJiraIssueTargetProject
    newJiraIssueTargetProjectSelectionKey: typeof newJiraIssueTargetProjectSelectionKey
    newJiraIssueTargetType: typeof newJiraIssueTargetType
    visibleJiraCreateFields: typeof visibleJiraCreateFields
    hasMissingJiraCreateField: typeof hasMissingJiraCreateField
    handleNewJiraIssueProjectComboboxOpenChange: typeof handleNewJiraIssueProjectComboboxOpenChange
    handleNewJiraIssueProjectSelect: typeof handleNewJiraIssueProjectSelect
    handleNewJiraIssueProjectTriggerKeyDown: typeof handleNewJiraIssueProjectTriggerKeyDown
  }
  nextModel.includeJiraSiteNameInProjectLabel = includeJiraSiteNameInProjectLabel
  nextModel.sortedAvailableJiraProjects = sortedAvailableJiraProjects
  nextModel.filteredNewJiraIssueProjects = filteredNewJiraIssueProjects
  nextModel.newJiraIssueTargetProject = newJiraIssueTargetProject
  nextModel.newJiraIssueTargetProjectSelectionKey = newJiraIssueTargetProjectSelectionKey
  nextModel.newJiraIssueTargetType = newJiraIssueTargetType
  nextModel.visibleJiraCreateFields = visibleJiraCreateFields
  nextModel.hasMissingJiraCreateField = hasMissingJiraCreateField
  nextModel.handleNewJiraIssueProjectComboboxOpenChange =
    handleNewJiraIssueProjectComboboxOpenChange
  nextModel.handleNewJiraIssueProjectSelect = handleNewJiraIssueProjectSelect
  nextModel.handleNewJiraIssueProjectTriggerKeyDown = handleNewJiraIssueProjectTriggerKeyDown
  return Object.assign(nextModel, {
    newJiraIssueAssignee,
    setNewJiraIssueAssignee,
    newJiraIssueDescriptionField
  })
}

export type TaskPageJiraCreationProjectsModel = ReturnType<typeof useTaskPageJiraCreationProjects>
