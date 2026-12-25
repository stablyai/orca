import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useState, useEffect } from 'react'
import type { LinearTeam } from '../../../../shared/linear/workspace-types'
import type { JiraProject } from '../../../../shared/jira/jira-types'
import { jiraListProjects } from '@/runtime/jira/runtime-jira-client'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
export function useTaskPageProviderMetadata(
  groups: Pick<
    TaskPageGroups,
    'providerStatus' | 'accountScope' | 'sourceState' | 'sourceHosts' | 'resumeState'
  >
) {
  const { providerRuntimeContextKey, linearConnected, jiraConnected } = groups.providerStatus
  const { selectedLinearWorkspaceId, selectedJiraSiteId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext, jiraTaskSourceContext } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const { getCachedLinearTeams, listLinearTeams } = appStoreActions
  // Fetch all teams; the current issue window may contain only a subset.
  const [availableTeams, setAvailableTeams] = useState<LinearTeam[]>([])
  const [linearTeamRefreshNonce, setLinearTeamRefreshNonce] = useState(0)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (taskSource !== 'linear' || !linearConnected) {
      setAvailableTeams([])
      return
    }
    let cancelled = false
    const cachedTeams = getCachedLinearTeams(selectedLinearWorkspaceId, {
      sourceContext: linearTaskSourceContext
    })
    // On workspace switch, replace prior teams with that workspace’s cache while fetching.
    setAvailableTeams(cachedTeams ?? [])
    void listLinearTeams(selectedLinearWorkspaceId, {
      sourceContext: linearTaskSourceContext
    })
      .then((teams) => {
        if (!cancelled) {
          setAvailableTeams(teams)
        }
      })
      .catch(() => {
        if (!cancelled) {
          console.warn('[TaskPage] Failed to fetch Linear teams')
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    taskSource,
    linearConnected,
    selectedLinearWorkspaceId,
    linearTeamRefreshNonce,
    taskResumeApplied,
    getCachedLinearTeams,
    listLinearTeams,
    linearTaskSourceContext
  ])
  const [availableJiraProjects, setAvailableJiraProjects] = useState<JiraProject[]>([])
  const [jiraProjectsLoading, setJiraProjectsLoading] = useState(false)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (taskSource !== 'jira' || !jiraConnected) {
      setAvailableJiraProjects([])
      setJiraProjectsLoading(false)
      return
    }
    let cancelled = false
    setAvailableJiraProjects([])
    setJiraProjectsLoading(true)
    // Why: key on the default host, not on every setting. An unrelated setting change emptied this
    // list and reset an open new issue form.
    void jiraListProjects(
      jiraTaskSourceContext ?? defaultScopeSource(useAppStore.getState().settings),
      selectedJiraSiteId
    )
      .then((projects) => {
        if (!cancelled) {
          setAvailableJiraProjects(projects)
        }
      })
      .catch(() => {
        if (!cancelled) {
          console.warn('[TaskPage] Failed to fetch Jira projects')
        }
      })
      .finally(() => {
        if (!cancelled) {
          setJiraProjectsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    providerRuntimeContextKey,
    taskSource,
    jiraConnected,
    selectedJiraSiteId,
    taskResumeApplied,
    jiraTaskSourceContext
  ])

  return {
    linearTeams: { availableTeams, setAvailableTeams, setLinearTeamRefreshNonce },
    jiraProjectList: { availableJiraProjects, jiraProjectsLoading }
  }
}
