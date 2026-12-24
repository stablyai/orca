import type { StateCreator } from 'zustand'
import type { CacheEntry } from '../../github/cache/cache-model'
import type { AppState } from '../../types'
import type {
  JiraAuthType,
  JiraConnectionStatus,
  JiraIssue,
  JiraIssueFilter,
  JiraIssueListFilters,
  JiraSiteSelection,
  JiraViewer
} from '../../../../../shared/jira/jira-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

export type JiraReadOptions = {
  sourceContext?: TaskSourceContext | null
  siteId?: JiraSiteSelection | null
}

export type JiraCollectionReadOptions = JiraReadOptions & {
  force?: boolean
  filters?: JiraIssueListFilters
}
export type JiraSearchOptions = JiraCollectionReadOptions & { signal?: AbortSignal }
export type JiraPatchOptions = {
  sourceContext?: TaskSourceContext | null
  siteId?: string | null
  contextKey?: string
}
export type JiraIssueSummaryLookupOptions = { force?: boolean; signal?: AbortSignal }

export type JiraSlice = {
  jiraStatus: JiraConnectionStatus
  jiraStatusChecked: boolean
  jiraStatusContextKey: string | null
  jiraConnectionRevisions: Record<string, number>
  jiraIssueCache: Record<string, CacheEntry<JiraIssue>>
  jiraIssueSummaryCache: Record<string, CacheEntry<JiraIssue | null>>
  jiraSearchCache: Record<string, CacheEntry<JiraIssue[]>>

  checkJiraConnection: () => Promise<void>
  /** Whether the Jira connection Tasks shows is connected now. A checked status of the current host
   *  and session answers; otherwise it is read once first, and a newer read started meanwhile
   *  answers instead. False when the read failed, or a mutation or a host change superseded it. */
  confirmJiraConnection: () => Promise<boolean>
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

type JiraStateCreator = StateCreator<AppState, [], [], JiraSlice>

export type JiraSliceSet = Parameters<JiraStateCreator>[0]
export type JiraSliceGet = Parameters<JiraStateCreator>[1]
