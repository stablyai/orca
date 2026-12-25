import React from 'react'
import { useTaskPageSourceGroups } from './use-task-page-source-groups'
import { useTaskPageGitHubListState } from './github/listing/use-task-page-github-list-state'
import { useTaskPageGitHubDetail } from './github/use-task-page-github-detail'
import { useTaskPageGitHubCacheReconciliation } from './github/cache/use-task-page-github-cache-reconciliation'
import { useTaskPageGitHubIssueDraft } from './github/issue-creation/use-task-page-github-issue-draft'
import { useTaskPageDetailRouting } from './use-task-page-detail-routing'
import { useTaskPageLinearViewState } from './linear/use-task-page-linear-view-state'
import { useTaskPageLinearContextState } from './linear/use-task-page-linear-context-state'
import { useTaskPageLinearContextActions } from './linear/use-task-page-linear-context-actions'
import { useTaskPageJiraListState } from './jira/use-task-page-jira-list-state'
import { useTaskPageResumeRestoration } from './use-task-page-resume-restoration'
import { useTaskPageProviderMetadata } from './use-task-page-provider-metadata'
import { useTaskPageGitLabLoading } from './gitlab/use-task-page-gitlab-loading'
import { useTaskPageLinearListSelection } from './linear/issues/use-task-page-linear-list-selection'
import { useTaskPageLinearFilterSelection } from './linear/issues/use-task-page-linear-filter-selection'
import { useTaskPageLinearListProjection } from './linear/issues/use-task-page-linear-list-projection'
import { useTaskPageLinearListPresentation } from './linear/issues/use-task-page-linear-list-presentation'
import { useTaskPageLinearBoard } from './linear/issues/use-task-page-linear-board'
import { useTaskPageJiraListProjection } from './jira/listing/use-task-page-jira-list-projection'
import { useTaskPageLinearCreationState } from './linear/creation/use-task-page-linear-creation-state'
import { useTaskPageGitHubMutationState } from './github/mutations/use-task-page-github-mutation-state'
import { useTaskPageSourceDisplay } from './use-task-page-source-display'
import { useTaskPageJiraCreationState } from './jira/creation/use-task-page-jira-creation-state'
import { useTaskPageJiraCreationProjects } from './jira/creation/use-task-page-jira-creation-projects'
import { useTaskPageJiraCreationMetadata } from './jira/creation/use-task-page-jira-creation-metadata'
import { useTaskPageGitHubListProjection } from './github/listing/use-task-page-github-list-projection'
import { useTaskPageGitHubSearchPagination } from './github/listing/use-task-page-github-search-pagination'
import { useTaskPageGitHubLandingRefresh } from './github/refresh/use-task-page-github-landing-refresh'
import { useTaskPageGitHubQuietRefreshScope } from './github/refresh/use-task-page-github-quiet-refresh'
import { useTaskPageGitHubQuietRefreshEffect } from './github/refresh/use-task-page-github-quiet-refresh-effect'
import { useTaskPageSearchActions } from './use-task-page-search-actions'
import { useTaskPageWorkspaceActions } from './use-task-page-workspace-actions'
import { useTaskPageGitHubIssueCreation } from './github/issue-creation/use-task-page-github-issue-creation'
import { useTaskPageLinearProjectCreation } from './linear/creation/use-task-page-linear-project-creation'
import { useTaskPageLinearIssueCreation } from './linear/creation/use-task-page-linear-issue-creation'
import { useTaskPageJiraIssueCreation } from './jira/creation/use-task-page-jira-issue-creation'
import { useTaskPageJiraSummaryGeneration } from './jira/creation/use-task-page-jira-summary-generation'
import { useTaskPageGlobalEffects } from './use-task-page-global-effects'
import { useTaskPageLinearListEffects } from './linear/issues/use-task-page-linear-list-effects'
import { useTaskPageLinearInOrcaEffects } from './linear/issues/use-task-page-linear-in-orca-effects'
import { useTaskPageLinearCollectionEffects } from './linear/projects/use-task-page-linear-collection-effects'
import { useTaskPageLinearCustomViewEffects } from './linear/views/use-task-page-linear-custom-view-effects'
import { useTaskPageJiraListEffects } from './jira/listing/use-task-page-jira-list-effects'
import { useTaskPageComposerActions } from './use-task-page-composer-actions'
import type { TaskPageGroups } from './task-page-groups'
import { TaskPageSurface } from './Surface'

function useTaskPageGroups(): TaskPageGroups {
  const { gitlabFetch, source } = useTaskPageSourceGroups()
  const { githubSearch, githubPages, githubScroll, githubLoad } = useTaskPageGitHubListState(source)
  const { githubCache, codeHostDetail } = useTaskPageGitHubDetail({
    ...source,
    githubSearch,
    githubPages,
    githubScroll
  })
  const githubSources = useTaskPageGitHubCacheReconciliation({
    ...source,
    githubPages,
    githubLoad,
    githubCache
  })
  const newGitHubIssue = useTaskPageGitHubIssueDraft(source)
  const { jiraDetail, detailPage, linearDetail } = useTaskPageDetailRouting({
    ...source,
    codeHostDetail
  })
  const {
    linearAttachments,
    linearIssueList,
    linearFilterState,
    linearProjectList,
    linearView,
    linearProject
  } = useTaskPageLinearViewState(source)
  const { linearBoardDrag, linearRequests, linearCustomViews } =
    useTaskPageLinearContextState(source)
  const linearNavigation = useTaskPageLinearContextActions({
    linearDetail,
    linearView,
    linearProject,
    linearCustomViews
  })
  const {
    jiraSavedFilterState,
    jiraFavouriteState,
    jiraQuickFilterState,
    jiraSearch,
    jiraView,
    jiraLoad
  } = useTaskPageJiraListState(source)
  useTaskPageResumeRestoration({
    ...source,
    githubSearch,
    linearIssueList,
    linearFilterState,
    linearProjectList,
    linearView,
    linearProject,
    linearRequests,
    linearCustomViews,
    jiraSearch
  })
  const { linearTeams, jiraProjectList } = useTaskPageProviderMetadata(source)
  const gitlabList = useTaskPageGitLabLoading({ ...source, gitlabFetch, githubLoad })
  const { linearTeamPicker, activeLinearList } = useTaskPageLinearListSelection({
    ...source,
    linearIssueList,
    linearProject,
    linearCustomViews,
    linearTeams
  })
  const linearFilters = useTaskPageLinearFilterSelection({
    linearIssueList,
    linearFilterState,
    linearView,
    linearTeams,
    linearTeamPicker,
    activeLinearList
  })
  const linearListPage = useTaskPageLinearListProjection({
    linearIssueList,
    linearView,
    linearProject,
    linearCustomViews,
    linearTeamPicker,
    activeLinearList
  })
  const linearPresentation = useTaskPageLinearListPresentation({
    linearView,
    linearTeamPicker,
    linearListPage
  })
  const linearBoard = useTaskPageLinearBoard({
    ...source,
    linearView,
    linearBoardDrag,
    linearListPage
  })
  const { jiraProjectPick, jiraListing } = useTaskPageJiraListProjection({
    ...source,
    jiraDetail,
    linearAttachments,
    jiraSearch,
    jiraView,
    jiraLoad,
    jiraProjectList
  })
  const { connectDialogs, newLinearProject, newLinearIssue } = useTaskPageLinearCreationState({
    ...source,
    codeHostDetail,
    newGitHubIssue,
    linearDetail,
    linearProject,
    linearTeams
  })
  const githubMutations = useTaskPageGitHubMutationState({
    ...source,
    githubSearch,
    githubPages,
    githubLoad,
    githubSources
  })
  const sourceDisplay = useTaskPageSourceDisplay({ ...source, githubSources, githubMutations })
  const { jiraCreateOptions, newJiraIssue } = useTaskPageJiraCreationState({
    ...source,
    newLinearIssue
  })
  const newJiraIssueTarget = useTaskPageJiraCreationProjects({
    ...source,
    jiraProjectList,
    jiraCreateOptions,
    newJiraIssue
  })
  useTaskPageJiraCreationMetadata({
    ...source,
    jiraCreateOptions,
    newJiraIssue,
    newJiraIssueTarget
  })
  const githubListing = useTaskPageGitHubListProjection({
    ...source,
    githubSearch,
    githubPages,
    githubLoad,
    githubCache,
    githubSources,
    githubMutations
  })
  const githubPaging = useTaskPageGitHubSearchPagination({
    ...source,
    githubSearch,
    githubPages,
    githubLoad,
    githubMutations
  })
  useTaskPageGitHubLandingRefresh({
    ...source,
    githubSearch,
    githubPages,
    githubScroll,
    githubLoad,
    githubSources,
    githubMutations
  })
  const quietRefresh = useTaskPageGitHubQuietRefreshScope({ githubMutations })
  useTaskPageGitHubQuietRefreshEffect({
    ...source,
    githubSearch,
    githubPages,
    githubLoad,
    githubMutations,
    quietRefresh
  })
  const githubSearchActions = useTaskPageSearchActions({
    githubSearch,
    githubLoad,
    githubMutations,
    githubPaging
  })
  const workspaceActions = useTaskPageWorkspaceActions(source)
  const githubIssueActions = useTaskPageGitHubIssueCreation({
    githubLoad,
    codeHostDetail,
    newGitHubIssue
  })
  const linearProjectActions = useTaskPageLinearProjectCreation({
    ...source,
    linearProjectList,
    linearView,
    linearProject,
    linearNavigation,
    newLinearProject
  })
  const linearIssueActions = useTaskPageLinearIssueCreation({
    ...source,
    linearDetail,
    linearView,
    linearProject,
    newLinearIssue
  })
  const jiraIssueActions = useTaskPageJiraIssueCreation({
    ...source,
    jiraDetail,
    jiraLoad,
    jiraCreateOptions,
    newJiraIssue,
    newJiraIssueTarget
  })
  const jiraSummary = useTaskPageJiraSummaryGeneration({
    ...source,
    newJiraIssue,
    newJiraIssueTarget
  })
  const githubActivity = useTaskPageGlobalEffects({
    ...source,
    githubLoad,
    codeHostDetail,
    newGitHubIssue,
    jiraDetail,
    detailPage,
    linearDetail,
    newLinearIssue,
    newJiraIssue,
    githubListing
  })
  useTaskPageLinearListEffects({
    ...source,
    linearIssueList,
    linearFilterState,
    linearView,
    linearProject,
    linearRequests,
    linearCustomViews
  })
  useTaskPageLinearInOrcaEffects({
    ...source,
    linearAttachments,
    linearIssueList,
    linearView,
    linearRequests
  })
  useTaskPageLinearCollectionEffects({
    ...source,
    linearProjectList,
    linearView,
    linearProject,
    linearCustomViews
  })
  useTaskPageLinearCustomViewEffects({
    ...source,
    linearDetail,
    linearView,
    linearCustomViews,
    linearListPage
  })
  useTaskPageJiraListEffects({
    ...source,
    jiraDetail,
    jiraSavedFilterState,
    jiraFavouriteState,
    jiraQuickFilterState,
    jiraSearch,
    jiraView,
    jiraLoad,
    jiraProjectList,
    jiraProjectPick,
    jiraListing
  })
  const { listChrome, composerActions } = useTaskPageComposerActions({
    ...source,
    codeHostDetail,
    jiraDetail,
    linearDetail,
    linearIssueList,
    linearProjectList,
    linearView,
    linearProject,
    linearRequests,
    linearCustomViews,
    linearTeams,
    linearTeamPicker
  })
  return {
    ...source,
    githubSearch,
    githubPages,
    githubScroll,
    githubLoad,
    githubCache,
    codeHostDetail,
    githubSources,
    newGitHubIssue,
    jiraDetail,
    detailPage,
    linearDetail,
    linearAttachments,
    linearIssueList,
    linearFilterState,
    linearProjectList,
    linearView,
    linearProject,
    linearBoardDrag,
    linearRequests,
    linearCustomViews,
    linearNavigation,
    jiraSavedFilterState,
    jiraFavouriteState,
    jiraQuickFilterState,
    jiraSearch,
    jiraView,
    jiraLoad,
    linearTeams,
    jiraProjectList,
    gitlabList,
    linearTeamPicker,
    activeLinearList,
    linearFilters,
    linearListPage,
    linearPresentation,
    linearBoard,
    jiraProjectPick,
    jiraListing,
    connectDialogs,
    newLinearProject,
    newLinearIssue,
    githubMutations,
    sourceDisplay,
    jiraCreateOptions,
    newJiraIssue,
    newJiraIssueTarget,
    githubListing,
    githubPaging,
    quietRefresh,
    githubSearchActions,
    workspaceActions,
    githubIssueActions,
    linearProjectActions,
    linearIssueActions,
    jiraIssueActions,
    jiraSummary,
    githubActivity,
    listChrome,
    composerActions
  }
}

export default function TaskPage(): React.JSX.Element {
  return <TaskPageSurface groups={useTaskPageGroups()} />
}
