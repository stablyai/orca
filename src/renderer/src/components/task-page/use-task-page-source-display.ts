import type { TaskPageGroups } from './task-page-groups'
import { useMemo } from 'react'
import { isPluginTaskSourceId } from '#shared/work-items/task-providers'
import { buildGitHubRepoUrl } from '../../../../shared/github/repositories/links'
import { getTaskSourceContextSummary } from './source-selection/task-source-context-summary'
import { getGitHubProjectSourceSummary } from './task-page-source-context'

/** The Tasks source claims (summary, repo link) come from the list's resolved sources once mode and kind are known. */
export function useTaskPageSourceDisplay(
  groups: Pick<
    TaskPageGroups,
    | 'repoScope'
    | 'accountScope'
    | 'listOptions'
    | 'sourceState'
    | 'taskHosts'
    | 'sourceHosts'
    | 'githubModeState'
    | 'githubSources'
    | 'githubMutations'
  >
) {
  const { selectedRepos } = groups.repoScope
  const { selectedLinearWorkspace, selectedJiraSite } = groups.accountScope
  const { sourceOptions, pluginTaskSources } = groups.listOptions
  const { taskSource } = groups.sourceState
  const { taskSourceRepoContexts, hostRegistryById, hostLabelById } = groups.taskHosts
  const {
    taskSourceHostAvailability,
    accountBackedTaskSourceHostId,
    accountBackedTaskSourceHostAvailability
  } = groups.sourceHosts
  const { githubMode } = groups.githubModeState
  const { perRepoSourceState, githubSourceDisplayState } = groups.githubSources
  const { activeGithubTaskKind } = groups.githubMutations
  // Why strict kind: Issues and PRs resolve independently; the other kind's repo is not this list's source.
  const githubActiveSources = useMemo(
    () =>
      githubSourceDisplayState.map(
        ({ sources }) => (activeGithubTaskKind === 'prs' ? sources?.prs : sources?.issues) ?? null
      ),
    [activeGithubTaskKind, githubSourceDisplayState]
  )
  const linearWorkspaceName =
    selectedLinearWorkspace?.organizationName ?? selectedLinearWorkspace?.id ?? null
  const jiraSiteName = selectedJiraSite?.displayName ?? selectedJiraSite?.siteUrl ?? null
  // Why the catalog dep: it changes with the language, and the summary's own copy is translated too.
  const taskSourceContextSummary = useMemo(() => {
    if (isPluginTaskSourceId(taskSource)) {
      const label =
        pluginTaskSources.find((source) => source.sourceKey === taskSource)?.title ?? taskSource
      return { label, title: label }
    }
    const providerLabel =
      sourceOptions.find((source) => source.id === taskSource)?.label ?? taskSource
    if (taskSource === 'github' && githubMode === 'project') {
      return getGitHubProjectSourceSummary({
        providerLabel,
        hostId: accountBackedTaskSourceHostId,
        host: hostRegistryById.get(accountBackedTaskSourceHostId),
        hostLabelById
      })
    }
    if (taskSource === 'linear' || taskSource === 'jira') {
      return getTaskSourceContextSummary({
        provider: taskSource,
        providerLabel,
        hostAvailability: accountBackedTaskSourceHostAvailability,
        accountHostId: accountBackedTaskSourceHostId,
        hostLabelById,
        linearWorkspaceName,
        jiraSiteName
      })
    }
    return getTaskSourceContextSummary({
      provider: taskSource,
      providerLabel,
      repoContexts: taskSourceRepoContexts,
      // Why: GitLab resolves no list source here, so it makes no repository claim.
      repoIdentities:
        taskSource === 'github'
          ? githubActiveSources.map((source) =>
              source ? { provider: 'github' as const, ...source } : null
            )
          : taskSourceRepoContexts.map(() => null),
      hostAvailability: taskSourceHostAvailability,
      hostLabelById,
      selectedRepoCount: selectedRepos.length
    })
  }, [
    accountBackedTaskSourceHostAvailability,
    accountBackedTaskSourceHostId,
    githubActiveSources,
    githubMode,
    hostLabelById,
    hostRegistryById,
    jiraSiteName,
    linearWorkspaceName,
    pluginTaskSources,
    selectedRepos.length,
    sourceOptions,
    taskSource,
    taskSourceHostAvailability,
    taskSourceRepoContexts
  ])
  const selectedGitHubRepoExternalLink = useMemo(() => {
    if (selectedRepos.length !== 1) {
      return null
    }
    const [repo] = selectedRepos
    // Why: Projects keeps its selected-repository shortcut; Issues/PRs open exactly the listed source.
    const projectSources =
      githubMode === 'project'
        ? perRepoSourceState.find((state) => state.repoId === repo.id)?.sources
        : null
    const slug =
      githubMode === 'project'
        ? activeGithubTaskKind === 'issues'
          ? (projectSources?.issues ?? projectSources?.prs)
          : (projectSources?.prs ?? projectSources?.issues)
        : githubActiveSources[0]
    const url = buildGitHubRepoUrl(slug)
    return url && slug ? { url, label: `${slug.owner}/${slug.repo}` } : null
  }, [activeGithubTaskKind, githubActiveSources, githubMode, perRepoSourceState, selectedRepos])
  return { taskSourceContextSummary, selectedGitHubRepoExternalLink }
}
