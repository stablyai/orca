import type { TaskPageGroups } from '../../task-page-groups'
import { useEffect, useRef } from 'react'
import { jiraListIssueTypes, jiraListCreateFields } from '@/runtime/jira/runtime-jira-client'
import { keepOfferedJiraChoices } from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
export function useTaskPageJiraCreationMetadata(
  groups: Pick<
    TaskPageGroups,
    'providerStatus' | 'sourceHosts' | 'jiraCreateOptions' | 'newJiraIssue' | 'newJiraIssueTarget'
  >
) {
  const { providerRuntimeContextKey, jiraConnected } = groups.providerStatus
  const { jiraTaskSourceContext } = groups.sourceHosts
  const {
    setAvailableJiraIssueTypes,
    setJiraIssueTypesLoading,
    setJiraCreateFields,
    setJiraCreateFieldsLoading,
    setJiraCreateFieldsError,
    jiraCreateFieldsRetryNonce
  } = groups.jiraCreateOptions
  const { newJiraIssueOpen, setNewJiraIssueTypeId, setNewJiraIssueCustomFieldValues } =
    groups.newJiraIssue
  const { newJiraIssueTargetProject, newJiraIssueTargetType } = groups.newJiraIssueTarget
  const loadedCreateFieldsTargetKeyRef = useRef<string | null>(null)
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
      loadedCreateFieldsTargetKeyRef.current = null
      setJiraCreateFields([])
      setJiraCreateFieldsLoading(false)
      setJiraCreateFieldsError(null)
      setNewJiraIssueCustomFieldValues({})
      return
    }
    let cancelled = false
    const createFieldsTargetKey = JSON.stringify([
      providerRuntimeContextKey,
      jiraTaskSourceContext?.hostId ?? null,
      jiraTaskSourceContext?.providerIdentity?.provider === 'jira'
        ? (jiraTaskSourceContext.providerIdentity.siteId ?? null)
        : null,
      jiraTaskSourceContext?.providerIdentity?.provider === 'jira'
        ? (jiraTaskSourceContext.providerIdentity.siteUrl ?? null)
        : null,
      newJiraIssueTargetProject.siteId ?? null,
      newJiraIssueTargetProject.id,
      newJiraIssueTargetType.id
    ])
    // The fields of the previous type stay until the new ones are here, so what was typed in them stays too.
    setJiraCreateFieldsLoading(true)
    setJiraCreateFieldsError(null)
    void jiraListCreateFields(
      jiraTaskSourceContext ?? defaultScopeSource(useAppStore.getState().settings),
      newJiraIssueTargetProject.id,
      newJiraIssueTargetType.id,
      newJiraIssueTargetProject.siteId
    )
      .then((fields) => {
        if (!cancelled) {
          loadedCreateFieldsTargetKeyRef.current = createFieldsTargetKey
          setJiraCreateFields(fields)
          setNewJiraIssueCustomFieldValues((values) => keepOfferedJiraChoices(fields, values))
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Keep loaded fields and typed values on a same-target reload failure; clear across targets to prevent stale leakage.
          if (loadedCreateFieldsTargetKeyRef.current !== createFieldsTargetKey) {
            loadedCreateFieldsTargetKeyRef.current = null
            setJiraCreateFields([])
            setNewJiraIssueCustomFieldValues({})
          }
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
      // Why: create fields are scoped to project + issue type; ignore late responses after switching either selector.
      cancelled = true
    }
  }, [
    providerRuntimeContextKey,
    jiraConnected,
    newJiraIssueOpen,
    newJiraIssueTargetProject,
    newJiraIssueTargetType,
    jiraTaskSourceContext,
    jiraCreateFieldsRetryNonce,
    setNewJiraIssueCustomFieldValues,
    setJiraCreateFieldsLoading,
    setJiraCreateFields,
    setJiraCreateFieldsError
  ])

  // Why: defense-in-depth — keep stale cache rows from leaking across the issue/PR split tabs.
}
