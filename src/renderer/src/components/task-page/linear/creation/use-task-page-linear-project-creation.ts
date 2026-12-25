import type { TaskPageGroups } from '../../task-page-groups'
import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import { useCallback } from 'react'
import { linearCreateProject } from '@/runtime/linear/runtime-linear-project-client'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function useTaskPageLinearProjectCreation(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'sourceHosts'
    | 'linearProjectList'
    | 'linearView'
    | 'linearProject'
    | 'linearNavigation'
    | 'newLinearProject'
  >
) {
  const { settings } = groups.taskPage
  const { linearTaskSourceContext } = groups.sourceHosts
  const { setLinearProjectSearchInput, setAppliedLinearProjectSearch, setLinearProjectsResult } =
    groups.linearProjectList
  const { setLinearRefreshNonce } = groups.linearView
  const { setSelectedLinearProjectDetail } = groups.linearProject
  const { openLinearProjectContext } = groups.linearNavigation
  const {
    setNewLinearProjectOpen,
    newLinearProjectName,
    setNewLinearProjectName,
    newLinearProjectDescription,
    setNewLinearProjectDescription,
    newLinearProjectContent,
    setNewLinearProjectContent,
    newLinearProjectLeadId,
    setNewLinearProjectLeadId,
    newLinearProjectMemberIds,
    setNewLinearProjectMemberIds,
    newLinearProjectLabelIds,
    setNewLinearProjectLabelIds,
    newLinearProjectPriority,
    setNewLinearProjectPriority,
    newLinearProjectStartDate,
    setNewLinearProjectStartDate,
    newLinearProjectTargetDate,
    setNewLinearProjectTargetDate,
    newLinearProjectSubmitting,
    setNewLinearProjectSubmitting,
    newLinearProjectTargetTeam,
    discardNewLinearProjectDraft
  } = groups.newLinearProject
  const handleCreateNewLinearProject = useCallback(async (): Promise<void> => {
    if (!newLinearProjectTargetTeam) {
      return
    }
    const name = newLinearProjectName.trim()
    if (!name || newLinearProjectSubmitting) {
      return
    }
    setNewLinearProjectSubmitting(true)
    try {
      const result = await linearCreateProject(
        linearTaskSourceContext ?? defaultScopeSource(settings),
        {
          name,
          description: newLinearProjectDescription.trim() || undefined,
          content: newLinearProjectContent.trim() || undefined,
          teamIds: [newLinearProjectTargetTeam.id],
          workspaceId: newLinearProjectTargetTeam.workspaceId,
          leadId: newLinearProjectLeadId || undefined,
          memberIds: newLinearProjectMemberIds.length > 0 ? newLinearProjectMemberIds : undefined,
          labelIds: newLinearProjectLabelIds.length > 0 ? newLinearProjectLabelIds : undefined,
          priority: newLinearProjectPriority,
          startDate: newLinearProjectStartDate || undefined,
          targetDate: newLinearProjectTargetDate || undefined
        }
      )
      if (!result.ok) {
        toast.error(
          taskProviderErrorMessage(result) ||
            translate('auto.components.TaskPage.3ca9b424a3', 'Failed to create project.')
        )
        return
      }
      const projectUrl = result.project.url
      toast.success(
        translate('auto.components.TaskPage.cb98f0350c', 'Created {{value0}}', {
          value0: result.project.name
        }),
        {
          action: projectUrl
            ? {
                label: translate('auto.components.TaskPage.9c57663908', 'View'),
                onClick: () => openAppHttpLink(projectUrl)
              }
            : undefined
        }
      )
      discardNewLinearProjectDraft()
      setNewLinearProjectOpen(false)
      setNewLinearProjectName('')
      setNewLinearProjectDescription('')
      setNewLinearProjectContent('')
      setNewLinearProjectLeadId(null)
      setNewLinearProjectMemberIds([])
      setNewLinearProjectLabelIds([])
      setNewLinearProjectPriority(0)
      setNewLinearProjectStartDate('')
      setNewLinearProjectTargetDate('')
      setAppliedLinearProjectSearch('')
      setLinearProjectSearchInput('')
      setLinearProjectsResult((current) => ({
        ...current,
        items: [result.project, ...current.items.filter((item) => item.id !== result.project.id)]
      }))
      setSelectedLinearProjectDetail(result.project)
      openLinearProjectContext(result.project)
      setLinearRefreshNonce((n) => n + 1)
    } catch (error) {
      toast.error(
        error instanceof Error
          ? taskProviderErrorText(error.message)
          : translate('auto.components.TaskPage.3ca9b424a3', 'Failed to create project.')
      )
    } finally {
      setNewLinearProjectSubmitting(false)
    }
  }, [
    newLinearProjectContent,
    newLinearProjectDescription,
    newLinearProjectLabelIds,
    newLinearProjectLeadId,
    newLinearProjectMemberIds,
    newLinearProjectName,
    newLinearProjectPriority,
    newLinearProjectStartDate,
    newLinearProjectSubmitting,
    newLinearProjectTargetDate,
    newLinearProjectTargetTeam,
    openLinearProjectContext,
    linearTaskSourceContext,
    settings,
    discardNewLinearProjectDraft,
    setNewLinearProjectMemberIds,
    setNewLinearProjectOpen,
    setNewLinearProjectTargetDate,
    setNewLinearProjectPriority,
    setNewLinearProjectDescription,
    setNewLinearProjectContent,
    setNewLinearProjectStartDate,
    setLinearProjectsResult,
    setLinearProjectSearchInput,
    setSelectedLinearProjectDetail,
    setLinearRefreshNonce,
    setNewLinearProjectLabelIds,
    setNewLinearProjectLeadId,
    setNewLinearProjectName,
    setNewLinearProjectSubmitting,
    setAppliedLinearProjectSearch
  ])
  return { handleCreateNewLinearProject }
}
