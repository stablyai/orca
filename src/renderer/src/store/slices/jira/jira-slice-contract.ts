import type { CacheEntry } from '../../github/cache/cache-model'
import type {
  JiraAuthType,
  JiraConnectionStatus,
  JiraIssue,
  JiraIssueFilter,
  JiraIssueListFilters,
  JiraSiteError,
  JiraSiteSelection,
  JiraViewer
} from '#shared/jira/jira-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

type JiraReadOptions = {
  sourceContext?: TaskSourceContext | null
  siteId?: JiraSiteSelection | null
}

type JiraCollectionReadOptions = JiraReadOptions & {
  force?: boolean
  filters?: JiraIssueListFilters
  /** Asks for read failures: sites missing beside the issues go here, and a login failure rejects. */
  onSiteErrors?: (errors: JiraSiteError[]) => void
}
type JiraSearchOptions = JiraCollectionReadOptions & {
  signal?: AbortSignal
  rejectCredentialError?: boolean
}
export type JiraPatchOptions = {
  sourceContext?: TaskSourceContext | null
  siteId?: string | null
  contextKey?: string
}
type JiraIssueSummaryLookupOptions = { force?: boolean; signal?: AbortSignal }

export type JiraCollectionCacheEntry = CacheEntry<JiraIssue[]> & {
  /** The sites missing from the issues. */
  siteErrors?: JiraSiteError[]
  /** The connection they were read on; any later one may reach those sites. */
  connection?: string
  /** Kept so edits to its rows still show, but never reused as an answer. */
  readAgain?: true
}

export type JiraSlice = {
  jiraStatus: JiraConnectionStatus
  jiraStatusChecked: boolean
  jiraStatusContextKey: string | null
  jiraConnectionRevisions: Record<string, number>
  jiraIssueCache: Record<string, CacheEntry<JiraIssue>>
  jiraIssueSummaryCache: Record<string, CacheEntry<JiraIssue | null>>
  jiraSearchCache: Record<string, JiraCollectionCacheEntry>

  checkJiraConnection: () => Promise<void>
  readJiraStatus: (sourceContext: TaskSourceContext) => Promise<JiraConnectionStatus>
  lookupJiraIssueSummary: (
    sourceContext: TaskSourceContext,
    key: string,
    siteId: string,
    options?: JiraIssueSummaryLookupOptions
  ) => Promise<JiraIssue | null>
  connectJira: (args: {
    siteUrl: string
    email: string
    apiToken: string
    authType?: JiraAuthType
  }) => Promise<{ ok: true; viewer: JiraViewer } | { ok: false; error: string }>
  testJiraConnection: (
    siteId?: string | null
  ) => Promise<{ ok: true; viewer: JiraViewer } | { ok: false; error: string }>
  selectJiraSite: (siteId: JiraSiteSelection) => Promise<void>
  disconnectJira: (siteId?: string | null) => Promise<void>
  fetchJiraIssue: (
    key: string,
    siteId?: string | null,
    options?: JiraReadOptions
  ) => Promise<JiraIssue | null>
  searchJiraIssues: (
    jql: string,
    limit?: number,
    options?: JiraSearchOptions
  ) => Promise<JiraIssue[]>
  listJiraIssues: (
    filter?: JiraIssueFilter,
    limit?: number,
    options?: JiraCollectionReadOptions
  ) => Promise<JiraIssue[]>
  patchJiraIssue: (issueKey: string, patch: Partial<JiraIssue>, options?: JiraPatchOptions) => void
}
