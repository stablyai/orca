import type { PickerProjectionModel } from './use-mobile-tasks-picker-projection'
import { jiraSiteLabel } from '../providers/jira/jira-mobile-connection'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { PickerOption } from '../../components/sheets/PickerModal'
import { useCallback, useMemo } from 'react'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  sortLinearIssues,
  groupSortedLinearIssues
} from '../item-detail/mobile-tasks-reviewer-linear'

export function useMobileTasksProviderViewProjection(model: PickerProjectionModel) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const {
    hostedRepos,
    items,
    linearDisplayProperties,
    jiraConnection,
    linearGroupBy,
    linearOrderBy,
    linearTeamPropertyTouched,
    linearTeams,
    linearWorkspaces,
    persistRepoSelection,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    setSelectedRepoIds,
    effectiveRepoIds
  } = model
  const jiraSelectedSite =
    jiraConnection.selection && jiraConnection.selection !== 'all'
      ? (jiraConnection.sites.find((site) => site.id === jiraConnection.selection) ?? null)
      : null
  const jiraSiteChipLabel = jiraSelectedSite
    ? jiraSiteLabel(jiraSelectedSite)
    : t('tasks.providerViewProjection.allSites', 'All sites')
  const linearWorkspaceLabel =
    selectedLinearWorkspaceId === 'all'
      ? t('tasks.providerViewProjection.allWorkspaces', 'All workspaces')
      : (linearWorkspaces.find((workspace) => workspace.id === selectedLinearWorkspaceId)
          ?.organizationName ??
        linearWorkspaces.find((workspace) => workspace.id === selectedLinearWorkspaceId)
          ?.displayName ??
        t('tasks.providerViewProjection.workspace', 'Workspace'))
  const linearWorkspaceOptions = useMemo<PickerOption<string>[]>(
    () => [
      { value: 'all', label: t('tasks.providerViewProjection.allWorkspaces', 'All workspaces') },
      ...linearWorkspaces.map((workspace) => ({
        value: workspace.id,
        label: workspace.organizationName ?? workspace.displayName ?? workspace.id
      }))
    ],
    [linearWorkspaces, t]
  )
  const count = selectedLinearTeamIds.size
  const linearTeamLabel =
    count === 0 || count === linearTeams.length
      ? t('tasks.providerViewProjection.allTeams', 'All teams')
      : count === 1
        ? (linearTeams.find((team) => selectedLinearTeamIds.has(team.id))?.name ??
          t('tasks.providerViewProjection.teams_one', '{{count}} team', { count }))
        : t('tasks.providerViewProjection.teams_other', '{{count}} teams', { count })
  const effectiveLinearDisplayProperties = useMemo(() => {
    const next = new Set(linearDisplayProperties)
    if (linearGroupBy === 'status') {
      next.delete('state')
    }
    if (linearGroupBy === 'assignee') {
      next.delete('assignee')
    }
    if (linearGroupBy === 'priority') {
      next.delete('priority')
    }
    if (linearGroupBy === 'team') {
      next.delete('team')
    }
    if (selectedLinearTeamIds.size <= 1 && !linearTeamPropertyTouched) {
      next.delete('team')
    } else if (selectedLinearTeamIds.size > 1 && !linearTeamPropertyTouched) {
      next.add('team')
    }
    return next
  }, [
    linearDisplayProperties,
    linearGroupBy,
    linearTeamPropertyTouched,
    selectedLinearTeamIds.size
  ])
  const linearIssuesForView = useMemo(
    () =>
      sortLinearIssues(
        items
          .filter(
            (item): item is Extract<TaskItem, { provider: 'linear' }> => item.provider === 'linear'
          )
          .map((item) => item.source),
        linearOrderBy
      ),
    [items, linearOrderBy]
  )
  const linearIssueSections = useMemo(
    () => groupSortedLinearIssues(linearIssuesForView, linearGroupBy, t, colors),
    [colors, linearGroupBy, linearIssuesForView, t]
  )
  // The chosen grouping makes the columns, except none, which still needs status columns.
  const linearBoardSections = useMemo(
    () =>
      linearGroupBy === 'none'
        ? groupSortedLinearIssues(linearIssuesForView, 'status', t, colors)
        : linearIssueSections,
    [colors, linearGroupBy, linearIssueSections, linearIssuesForView, t]
  )
  const toggleRepoSelection = useCallback(
    (repoId: string) => {
      // User edits rewrite selections from listed repos, matching what the picker displays.
      const next = new Set(effectiveRepoIds)
      if (next.has(repoId)) {
        next.delete(repoId)
      } else {
        next.add(repoId)
      }
      const normalized =
        next.size === 0 || next.size === hostedRepos.length ? new Set<string>() : next
      setSelectedRepoIds(normalized)
      persistRepoSelection(normalized, hostedRepos)
    },
    [effectiveRepoIds, hostedRepos, persistRepoSelection]
  )

  return {
    ...model,
    jiraSiteChipLabel,
    linearWorkspaceLabel,
    linearWorkspaceOptions,
    linearTeamLabel,
    effectiveLinearDisplayProperties,
    linearIssuesForView,
    linearIssueSections,
    linearBoardSections,
    toggleRepoSelection
  }
}

export type ProviderViewProjectionModel = ReturnType<typeof useMobileTasksProviderViewProjection>
