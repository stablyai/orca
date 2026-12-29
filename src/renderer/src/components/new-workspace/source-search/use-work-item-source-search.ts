import { resolveWorkItemSourceRow } from './work-item-source-selection'
import { parseGitLabIssueOrMRLink } from '#shared/new-workspace/gitlab-links'
import { useCallback, useEffect, useMemo } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getJiraIssueSearchQuery } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import { isSmartWorkspaceSourceQueryWithinLimit } from '../../../../../shared/new-workspace/smart-workspace-source-query'
import { parseBoundedSmartWorkspaceLinearIssueUrlIntent } from '../../../../../shared/new-workspace/smart-workspace-linear-intent'
import {
  EMPTY_REPO_SEARCH_REPOS,
  type NormalizedWorkItemSourceSearchProps,
  type WorkItemSourceSearchProps
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { useWorkItemSourceFoundation } from './use-work-item-source-foundation'
import { useSmartWorkspaceGithubSearch } from './use-smart-workspace-github-search'
import { useSmartWorkspaceJiraSearch } from './use-smart-workspace-jira-search'
import { useSmartWorkspaceGitlabSearch } from './use-smart-workspace-gitlab-search'
import { useWorkItemSourcePresentation } from './use-work-item-source-presentation'
import { useSmartWorkspaceSecondarySearches } from './use-smart-workspace-secondary-searches'
import { useItsaplanComposerSource } from './use-itsaplan-composer-source'

export function useWorkItemSourceSearch({
  jiraSourceContext = null,
  disabled = false,
  textOnly = false,
  branchesEnabled = true,
  repoBackedSourcesDisabled = false,
  repoBackedSearchRepos = EMPTY_REPO_SEARCH_REPOS,
  crossRepoSwitchTarget = 'project',
  ...props
}: WorkItemSourceSearchProps) {
  // Why: translate()-based options must refresh on language changes without remounting.
  useUiLanguageRevision()
  const normalizedProps: NormalizedWorkItemSourceSearchProps = {
    ...props,
    jiraSourceContext,
    disabled,
    textOnly,
    branchesEnabled,
    repoBackedSourcesDisabled,
    repoBackedSearchRepos,
    crossRepoSwitchTarget
  }
  const foundation = useWorkItemSourceFoundation(normalizedProps)
  const repoWorktrees = useAppStoreEntry('worktreesByRepo', foundation.selectedRepo?.id ?? null)
  const detectedRepoWorktrees = useAppStoreEntry(
    'detectedWorktreesByRepo',
    foundation.selectedRepo?.id ?? null
  )
  const excludedBranchNames = useMemo(() => {
    const names = new Set<string>()
    for (const worktree of repoWorktrees ?? []) {
      const branch = worktree.branch.replace(/^refs\/heads\//, '')
      if (branch) {
        names.add(branch)
      }
    }
    for (const worktree of detectedRepoWorktrees?.worktrees ?? []) {
      const branch = worktree.branch.replace(/^refs\/heads\//, '')
      if (branch) {
        names.add(branch)
      }
    }
    return names
  }, [repoWorktrees, detectedRepoWorktrees])
  const { linearLoading, setLinearUrlLoadingFeedbackQuery } = foundation
  const linearUrlIntent = useMemo(
    () => parseBoundedSmartWorkspaceLinearIssueUrlIntent(foundation.value),
    [foundation.value]
  )
  const linearUrlIntentOwnsInput =
    linearUrlIntent !== null && (foundation.mode === 'smart' || foundation.mode === 'linear')
  const linearQuery = linearUrlIntentOwnsInput ? foundation.value : foundation.debouncedQuery
  const sourceQueryWithinLimit = useMemo(
    () => isSmartWorkspaceSourceQueryWithinLimit(foundation.debouncedQuery),
    [foundation.debouncedQuery]
  )
  const linearQueryWithinLimit = useMemo(
    () => isSmartWorkspaceSourceQueryWithinLimit(linearQuery),
    [linearQuery]
  )
  useEffect(() => {
    if (!linearUrlIntentOwnsInput || !linearLoading) {
      setLinearUrlLoadingFeedbackQuery(null)
      return
    }
    setLinearUrlLoadingFeedbackQuery(null)
    const timer = window.setTimeout(() => setLinearUrlLoadingFeedbackQuery(linearQuery), 200)
    return () => window.clearTimeout(timer)
  }, [linearLoading, setLinearUrlLoadingFeedbackQuery, linearQuery, linearUrlIntentOwnsInput])
  const gitlabLinkOwnsInput = useMemo(
    () =>
      sourceQueryWithinLimit &&
      foundation.mode === 'smart' &&
      parseGitLabIssueOrMRLink(foundation.debouncedQuery) !== null,
    [foundation.debouncedQuery, foundation.mode, sourceQueryWithinLimit]
  )
  const shouldQueryGithub =
    sourceQueryWithinLimit &&
    !gitlabLinkOwnsInput &&
    !repoBackedSourcesDisabled &&
    !foundation.jiraSource.intent &&
    !linearUrlIntentOwnsInput &&
    !textOnly &&
    foundation.repoBackedSearchTargets.length > 0 &&
    (foundation.mode === 'smart' || foundation.mode === 'github')
  const shouldQueryLinear =
    linearQueryWithinLimit &&
    !foundation.jiraSource.intent &&
    !textOnly &&
    foundation.linearAvailable &&
    (foundation.mode === 'smart' || foundation.mode === 'linear')
  const jiraSearchQuery =
    foundation.mode === 'jira' && !foundation.jiraSource.intent && sourceQueryWithinLimit
      ? getJiraIssueSearchQuery(foundation.debouncedQuery)
      : null
  const shouldQueryJira =
    !disabled &&
    !textOnly &&
    foundation.jiraSourceConnected &&
    jiraSourceContext !== null &&
    jiraSearchQuery !== null

  const githubRecovery = useSmartWorkspaceGithubSearch({
    foundation,
    sourceQueryWithinLimit,
    shouldQueryGithub
  })
  const branchesRecovery = useSmartWorkspaceSecondarySearches({
    foundation,
    excludedBranchCount: excludedBranchNames.size,
    shouldQueryLinear,
    linearQuery,
    linearUrlIntent,
    linearUrlIntentOwnsInput
  })
  const jiraRecovery = useSmartWorkspaceJiraSearch(
    foundation,
    shouldQueryJira ? jiraSearchQuery : null
  )
  const shouldQueryGitlab =
    sourceQueryWithinLimit &&
    !repoBackedSourcesDisabled &&
    !foundation.jiraSource.intent &&
    !linearUrlIntentOwnsInput &&
    !textOnly &&
    foundation.gitlabSourceAvailable &&
    foundation.repoBackedSearchTargets.length > 0 &&
    (foundation.mode === 'smart' || foundation.mode === 'gitlab')
  const gitlabRecovery = useSmartWorkspaceGitlabSearch({
    foundation,
    sourceQueryWithinLimit,
    shouldQueryGitlab
  })
  const itsaplan = useItsaplanComposerSource({
    selectedRepo: foundation.selectedRepo,
    mode: foundation.mode,
    debouncedQuery: foundation.debouncedQuery,
    connection: foundation.itsaplanConnection,
    enabled: !disabled && !textOnly && !repoBackedSourcesDisabled
  })
  const presentation = useWorkItemSourcePresentation(foundation, {
    excludedBranchNames,
    linearUrlIntent,
    linearUrlIntentOwnsInput,
    linearQuery,
    itsaplanIssues: itsaplan.itsaplanIssues,
    itsaplanLoading: itsaplan.itsaplanLoading
  })
  const jiraConnectionFailed = foundation.mode === 'jira' && foundation.jiraConnection.failed
  const queryChanged = foundation.value.trim() !== foundation.debouncedQuery.trim()
  const failedSources =
    disabled || queryChanged || foundation.jiraSource.intent
      ? []
      : [
          { mode: 'github' as const, ...githubRecovery },
          { mode: 'gitlab' as const, ...gitlabRecovery },
          { mode: 'branches' as const, ...branchesRecovery },
          {
            mode: 'jira' as const,
            failed: jiraConnectionFailed || jiraRecovery.failed,
            retry: jiraConnectionFailed ? foundation.jiraConnection.retry : jiraRecovery.retry
          },
          {
            mode: 'itsaplan' as const,
            failed:
              foundation.mode === 'itsaplan' &&
              (foundation.itsaplanConnection.failed || itsaplan.itsaplanReadFailed),
            // The status reread changes the read scope, so projects and issues are read again too.
            retry: foundation.itsaplanConnection.retry
          }
        ].filter(({ failed }) => failed)
  const resolveRow = useCallback(
    (row: (typeof presentation.rows)[number]) =>
      resolveWorkItemSourceRow(
        row,
        {
          github: foundation.githubSourceContext,
          gitlab: foundation.gitlabSourceContext ?? null,
          linear: foundation.linearSourceContext,
          jira: foundation.jiraSource.boundSourceContext ?? foundation.jiraSourceContext,
          itsaplan: itsaplan.itsaplanSourceContext
        },
        foundation.jiraConnectionStatus?.sites
      ),
    [
      foundation.githubSourceContext,
      foundation.gitlabSourceContext,
      foundation.linearSourceContext,
      foundation.jiraSource.boundSourceContext,
      foundation.jiraSourceContext,
      foundation.jiraConnectionStatus?.sites,
      itsaplan.itsaplanSourceContext
    ]
  )
  return {
    ...foundation,
    ...presentation,
    failedSources,
    resolveRow,
    linearStatusId: foundation.linearStatusId,
    itsaplanReadFailed: itsaplan.itsaplanReadFailed
  }
}

export type WorkItemSourceSearch = ReturnType<typeof useWorkItemSourceSearch>
