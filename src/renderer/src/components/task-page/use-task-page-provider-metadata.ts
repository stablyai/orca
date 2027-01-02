import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useState, useEffect, useCallback, useRef } from 'react'
import type { LinearTeam } from '#shared/linear/workspace-types'
import type { JiraProject } from '#shared/jira/jira-types'
import { jiraListProjects } from '@/runtime/jira/runtime-jira-client'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { linearTeamsCacheKey } from '@/store/slices/linear/linear-cache'
import { scopedLinearCacheKey } from '@/store/slices/linear/linear-slice-scope'
import { getTaskSourceCacheScope } from '#shared/work-items/task-source-context'

const NO_TEAMS: LinearTeam[] = []

export function useTaskPageProviderMetadata(
  groups: Pick<
    TaskPageGroups,
    'providerStatus' | 'accountScope' | 'sourceState' | 'sourceHosts' | 'resumeState' | 'jiraLoad'
  >
) {
  const { providerRuntimeContextKey, linearConnected, jiraConnected, jiraStatus } =
    groups.providerStatus
  const { selectedLinearWorkspaceId, selectedJiraSiteId } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext, jiraTaskSourceContext } = groups.sourceHosts
  const { taskResumeApplied } = groups.resumeState
  const { jiraRefreshNonce } = groups.jiraLoad
  const { listLinearTeams } = appStoreActions
  // Fetch all teams; the current issue window may contain only a subset.
  const [loadedTeams, setLoadedTeams] = useState<{ cacheKey: string; teams: LinearTeam[] } | null>(
    null
  )
  const linearTeamCacheKey = scopedLinearCacheKey(
    {
      cachePrefix: linearTaskSourceContext ? getTaskSourceCacheScope(linearTaskSourceContext) : null
    },
    linearTeamsCacheKey(selectedLinearWorkspaceId)
  )
  const setAvailableTeams = useCallback(
    (teams: LinearTeam[]) => setLoadedTeams({ cacheKey: linearTeamCacheKey, teams }),
    [linearTeamCacheKey]
  )
  const showsLinearTeams = taskSource === 'linear' && linearConnected
  const cachedTeams = useAppStoreKeyWhen(
    showsLinearTeams,
    'linearTeamCache',
    (cache) => cache[linearTeamCacheKey]?.data ?? null,
    null
  )
  // Derived in render, so the first list read of a workspace already names its teams.
  const availableTeams =
    (showsLinearTeams && loadedTeams?.cacheKey === linearTeamCacheKey
      ? loadedTeams.teams
      : cachedTeams) ?? NO_TEAMS
  const [linearTeamRefreshNonce, setLinearTeamRefreshNonce] = useState(0)
  useEffect(() => {
    if (!taskResumeApplied) {
      return
    }
    if (!showsLinearTeams) {
      setLoadedTeams(null)
      return
    }
    let cancelled = false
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
    showsLinearTeams,
    selectedLinearWorkspaceId,
    linearTeamRefreshNonce,
    taskResumeApplied,
    setAvailableTeams,
    listLinearTeams,
    linearTaskSourceContext
  ])
  const [availableJiraProjects, setAvailableJiraProjects] = useState<JiraProject[]>([])
  const [jiraProjectsLoading, setJiraProjectsLoading] = useState(false)
  const jiraProjectsFailedRef = useRef(false)
  const [jiraProjectsRetryNonce, setJiraProjectsRetryNonce] = useState(0)
  const jiraCredentialReadable = jiraStatus.credentialError === undefined
  useEffect(() => {
    // Only a failed list reloads on Refresh or once the login is readable again; a loaded one may back an open issue form.
    if (jiraCredentialReadable && jiraProjectsFailedRef.current) {
      jiraProjectsFailedRef.current = false
      setJiraProjectsRetryNonce((nonce) => nonce + 1)
    }
  }, [jiraCredentialReadable, jiraRefreshNonce])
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
    jiraProjectsFailedRef.current = false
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
          jiraProjectsFailedRef.current = true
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
    jiraTaskSourceContext,
    jiraProjectsRetryNonce
  ])

  return {
    linearTeams: { availableTeams, setAvailableTeams, setLinearTeamRefreshNonce },
    jiraProjectList: { availableJiraProjects, jiraProjectsLoading }
  }
}
