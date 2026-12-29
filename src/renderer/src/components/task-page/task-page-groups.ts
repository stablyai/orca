import type { useTaskPageStoreBindings } from './use-task-page-store-bindings'
import type { useTaskPageRepoSelection } from './use-task-page-repo-selection'
import type { useTaskPageRuntimeHosts } from './use-task-page-runtime-hosts'
import type { useTaskPageSourceAvailability } from './use-task-page-source-availability'
import type { useTaskPageSourceSummary } from './use-task-page-source-summary'
import type { useTaskPageProviderState } from './use-task-page-provider-state'
import type { useTaskPageGitHubListState } from './github/listing/use-task-page-github-list-state'
import type { useTaskPageGitHubDetail } from './github/use-task-page-github-detail'
import type { useTaskPageGitHubCacheReconciliation } from './github/cache/use-task-page-github-cache-reconciliation'
import type { useTaskPageGitHubIssueDraft } from './github/issue-creation/use-task-page-github-issue-draft'
import type { useTaskPageDetailRouting } from './use-task-page-detail-routing'
import type { useTaskPageLinearViewState } from './linear/use-task-page-linear-view-state'
import type { useTaskPageLinearContextState } from './linear/use-task-page-linear-context-state'
import type { useTaskPageLinearContextActions } from './linear/use-task-page-linear-context-actions'
import type { useTaskPageJiraListState } from './jira/use-task-page-jira-list-state'
import type { useTaskPageItsaplanListState } from './itsaplan/use-task-page-itsaplan-list-state'
import type { useTaskPageProviderMetadata } from './use-task-page-provider-metadata'
import type { useTaskPageGitLabLoading } from './gitlab/use-task-page-gitlab-loading'
import type { useTaskPageLinearListSelection } from './linear/issues/use-task-page-linear-list-selection'
import type { useTaskPageLinearFilterSelection } from './linear/issues/use-task-page-linear-filter-selection'
import type { useTaskPageLinearListProjection } from './linear/issues/use-task-page-linear-list-projection'
import type { useTaskPageLinearListPresentation } from './linear/issues/use-task-page-linear-list-presentation'
import type { useTaskPageLinearBoard } from './linear/issues/use-task-page-linear-board'
import type { useTaskPageJiraListProjection } from './jira/listing/use-task-page-jira-list-projection'
import type { useTaskPageLinearCreationState } from './linear/creation/use-task-page-linear-creation-state'
import type { useTaskPageGitHubMutationState } from './github/mutations/use-task-page-github-mutation-state'
import type { useTaskPageSourceDisplay } from './use-task-page-source-display'
import type { useTaskPageJiraCreationState } from './jira/creation/use-task-page-jira-creation-state'
import type { useTaskPageJiraCreationProjects } from './jira/creation/use-task-page-jira-creation-projects'
import type { useTaskPageGitHubListProjection } from './github/listing/use-task-page-github-list-projection'
import type { useTaskPageGitHubSearchPagination } from './github/listing/use-task-page-github-search-pagination'
import type { useTaskPageSearchActions } from './use-task-page-search-actions'
import type { useTaskPageWorkspaceActions } from './use-task-page-workspace-actions'
import type { useTaskPageGitHubIssueCreation } from './github/issue-creation/use-task-page-github-issue-creation'
import type { useTaskPageLinearProjectCreation } from './linear/creation/use-task-page-linear-project-creation'
import type { useTaskPageLinearIssueCreation } from './linear/creation/use-task-page-linear-issue-creation'
import type { useTaskPageJiraIssueCreation } from './jira/creation/use-task-page-jira-issue-creation'
import type { useTaskPageJiraSummaryGeneration } from './jira/creation/use-task-page-jira-summary-generation'
import type { useTaskPageGlobalEffects } from './use-task-page-global-effects'
import type { useTaskPageComposerActions } from './use-task-page-composer-actions'

/** The Tasks page's named groups; each hook and view picks the ones it uses. */
export type TaskPageGroups = {
  taskPage: ReturnType<typeof useTaskPageStoreBindings>['taskPage']
  repoCatalog: ReturnType<typeof useTaskPageStoreBindings>['repoCatalog']
  providerStatus: ReturnType<typeof useTaskPageStoreBindings>['providerStatus']
  repoScope: ReturnType<typeof useTaskPageRepoSelection>['repoScope']
  accountScope: ReturnType<typeof useTaskPageRepoSelection>['accountScope']
  listOptions: ReturnType<typeof useTaskPageRepoSelection>['listOptions']
  sourceState: ReturnType<typeof useTaskPageRuntimeHosts>['sourceState']
  taskHosts: ReturnType<typeof useTaskPageRuntimeHosts>['taskHosts']
  sourceHosts: ReturnType<typeof useTaskPageSourceAvailability>
  availabilityNotices: ReturnType<typeof useTaskPageSourceSummary>
  resumeState: ReturnType<typeof useTaskPageProviderState>['resumeState']
  githubModeState: ReturnType<typeof useTaskPageProviderState>['githubModeState']
  gitlabTodoList: ReturnType<typeof useTaskPageProviderState>['gitlabTodoList']
  gitlabPage: ReturnType<typeof useTaskPageProviderState>['gitlabPage']
  githubSearch: ReturnType<typeof useTaskPageGitHubListState>['githubSearch']
  githubPages: ReturnType<typeof useTaskPageGitHubListState>['githubPages']
  githubScroll: ReturnType<typeof useTaskPageGitHubListState>['githubScroll']
  githubLoad: ReturnType<typeof useTaskPageGitHubListState>['githubLoad']
  githubCache: ReturnType<typeof useTaskPageGitHubDetail>['githubCache']
  codeHostDetail: ReturnType<typeof useTaskPageGitHubDetail>['codeHostDetail']
  githubSources: ReturnType<typeof useTaskPageGitHubCacheReconciliation>
  newGitHubIssue: ReturnType<typeof useTaskPageGitHubIssueDraft>
  jiraDetail: ReturnType<typeof useTaskPageDetailRouting>['jiraDetail']
  itsaplanDetail: ReturnType<typeof useTaskPageDetailRouting>['itsaplanDetail']
  detailPage: ReturnType<typeof useTaskPageDetailRouting>['detailPage']
  linearDetail: ReturnType<typeof useTaskPageDetailRouting>['linearDetail']
  linearAttachments: ReturnType<typeof useTaskPageLinearViewState>['linearAttachments']
  linearTeamChoice: ReturnType<typeof useTaskPageLinearViewState>['linearTeamChoice']
  linearIssueList: ReturnType<typeof useTaskPageLinearViewState>['linearIssueList']
  linearFilterState: ReturnType<typeof useTaskPageLinearViewState>['linearFilterState']
  linearProjectList: ReturnType<typeof useTaskPageLinearViewState>['linearProjectList']
  linearView: ReturnType<typeof useTaskPageLinearViewState>['linearView']
  linearProject: ReturnType<typeof useTaskPageLinearViewState>['linearProject']
  linearBoardDrag: ReturnType<typeof useTaskPageLinearContextState>['linearBoardDrag']
  linearRequests: ReturnType<typeof useTaskPageLinearContextState>['linearRequests']
  linearCustomViews: ReturnType<typeof useTaskPageLinearContextState>['linearCustomViews']
  linearNavigation: ReturnType<typeof useTaskPageLinearContextActions>
  jiraSavedFilterState: ReturnType<typeof useTaskPageJiraListState>['jiraSavedFilterState']
  jiraFavouriteState: ReturnType<typeof useTaskPageJiraListState>['jiraFavouriteState']
  jiraQuickFilterState: ReturnType<typeof useTaskPageJiraListState>['jiraQuickFilterState']
  jiraSearch: ReturnType<typeof useTaskPageJiraListState>['jiraSearch']
  jiraView: ReturnType<typeof useTaskPageJiraListState>['jiraView']
  jiraLoad: ReturnType<typeof useTaskPageJiraListState>['jiraLoad']
  itsaplan: ReturnType<typeof useTaskPageItsaplanListState>
  linearTeams: ReturnType<typeof useTaskPageProviderMetadata>['linearTeams']
  jiraProjectList: ReturnType<typeof useTaskPageProviderMetadata>['jiraProjectList']
  gitlabList: ReturnType<typeof useTaskPageGitLabLoading>
  linearTeamPicker: ReturnType<typeof useTaskPageLinearListSelection>['linearTeamPicker']
  activeLinearList: ReturnType<typeof useTaskPageLinearListSelection>['activeLinearList']
  linearFilters: ReturnType<typeof useTaskPageLinearFilterSelection>
  linearListPage: ReturnType<typeof useTaskPageLinearListProjection>
  linearPresentation: ReturnType<typeof useTaskPageLinearListPresentation>
  linearBoard: ReturnType<typeof useTaskPageLinearBoard>
  jiraProjectPick: ReturnType<typeof useTaskPageJiraListProjection>['jiraProjectPick']
  jiraListing: ReturnType<typeof useTaskPageJiraListProjection>['jiraListing']
  connectDialogs: ReturnType<typeof useTaskPageLinearCreationState>['connectDialogs']
  newLinearProject: ReturnType<typeof useTaskPageLinearCreationState>['newLinearProject']
  newLinearIssue: ReturnType<typeof useTaskPageLinearCreationState>['newLinearIssue']
  githubMutations: ReturnType<typeof useTaskPageGitHubMutationState>
  sourceDisplay: ReturnType<typeof useTaskPageSourceDisplay>
  jiraCreateOptions: ReturnType<typeof useTaskPageJiraCreationState>['jiraCreateOptions']
  newJiraIssue: ReturnType<typeof useTaskPageJiraCreationState>['newJiraIssue']
  newJiraIssueTarget: ReturnType<typeof useTaskPageJiraCreationProjects>
  githubListing: ReturnType<typeof useTaskPageGitHubListProjection>
  githubPaging: ReturnType<typeof useTaskPageGitHubSearchPagination>
  githubSearchActions: ReturnType<typeof useTaskPageSearchActions>
  workspaceActions: ReturnType<typeof useTaskPageWorkspaceActions>
  githubIssueActions: ReturnType<typeof useTaskPageGitHubIssueCreation>
  linearProjectActions: ReturnType<typeof useTaskPageLinearProjectCreation>
  linearIssueActions: ReturnType<typeof useTaskPageLinearIssueCreation>
  jiraIssueActions: ReturnType<typeof useTaskPageJiraIssueCreation>
  jiraSummary: ReturnType<typeof useTaskPageJiraSummaryGeneration>
  githubActivity: ReturnType<typeof useTaskPageGlobalEffects>
  listChrome: ReturnType<typeof useTaskPageComposerActions>['listChrome']
  composerActions: ReturnType<typeof useTaskPageComposerActions>['composerActions']
}
