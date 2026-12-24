import type { JiraMediaFormat } from '../../../shared/jira/jira-attachment-image'
import type {
  JiraIssueSummaryGenerationRequest,
  JiraIssueSummaryGenerationCancellation
} from '../../../shared/jira/jira-issue-summary-generation'
import { ipcRenderer } from 'electron'
import type {
  JiraConnectionStatus,
  JiraIssueListFilters,
  JiraOAuthSitePicker,
  JiraProjectStatusOrder
} from '../../../shared/jira/jira-types'
import type { PreloadApi } from '../../api-types'

export const jiraApi = {
  oauthCancel: (): Promise<void> => ipcRenderer.invoke('jira:oauthCancel'),
  oauthStart: (): Promise<JiraOAuthSitePicker> => ipcRenderer.invoke('jira:oauthStart'),
  oauthFinish: (ticket: string, siteIds: string[]): Promise<JiraConnectionStatus> =>
    ipcRenderer.invoke('jira:oauthFinish', { ticket, siteIds }),
  oauthDisconnect: (siteId: string): Promise<void> =>
    ipcRenderer.invoke('jira:oauthDisconnect', { siteId }),

  connect: (args: {
    siteUrl: string
    email: string
    apiToken: string
    authType?: 'cloud' | 'server'
  }) => ipcRenderer.invoke('jira:connect', args),

  disconnect: (args?: { siteId?: string }): Promise<void> =>
    ipcRenderer.invoke('jira:disconnect', args),

  selectSite: (args: { siteId: string }) => ipcRenderer.invoke('jira:selectSite', args),

  status: () => ipcRenderer.invoke('jira:status'),

  readStatus: () => ipcRenderer.invoke('jira:readStatus'),

  testConnection: (args?: { siteId?: string }) => ipcRenderer.invoke('jira:testConnection', args),

  searchIssues: (args: { jql: string; limit?: number; siteId?: string; requestId?: string }) =>
    ipcRenderer.invoke('jira:searchIssues', args),
  cancelSearchIssues: (args: { requestId: string }): Promise<void> =>
    ipcRenderer.invoke('jira:cancelSearchIssues', args),

  listIssues: (args?: {
    filter?: 'assigned' | 'reported' | 'all' | 'done'
    filters?: JiraIssueListFilters
    limit?: number
    siteId?: string
  }) => ipcRenderer.invoke('jira:listIssues', args),

  getIssue: (args: { key: string; siteId?: string; mediaFormat?: JiraMediaFormat }) =>
    ipcRenderer.invoke('jira:getIssue', args),

  lookupIssueSummary: (args: { key: string; siteId: string; requestId?: string }) =>
    ipcRenderer.invoke('jira:lookupIssueSummary', args),
  cancelIssueSummary: (args: { requestId: string }): Promise<void> =>
    ipcRenderer.invoke('jira:cancelIssueSummary', args),

  createIssue: (args: {
    siteId?: string
    projectId: string
    issueTypeId: string
    title: string
    description?: string
    customFields?: Record<string, unknown>
    userFieldKeys?: string[]
  }): Promise<{ ok: true; id: string; key: string; url: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('jira:createIssue', args),

  generateIssueSummary: (args: JiraIssueSummaryGenerationRequest) =>
    ipcRenderer.invoke('jira:generateIssueSummary', args),
  cancelGenerateIssueSummary: (args: JiraIssueSummaryGenerationCancellation): Promise<void> =>
    ipcRenderer.invoke('jira:cancelGenerateIssueSummary', args),

  updateIssue: (args: {
    key: string
    updates: unknown
    siteId?: string
  }): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke('jira:updateIssue', args),

  addIssueComment: (args: {
    key: string
    body: string
    siteId?: string
  }): Promise<{ ok: true; id: string } | { ok: false; error: string }> =>
    ipcRenderer.invoke('jira:addIssueComment', args),

  issueComments: (args: {
    key: string
    siteId?: string
    strict?: boolean
    mediaFormat?: JiraMediaFormat
  }) => ipcRenderer.invoke('jira:issueComments', args),

  listProjects: (args?: { siteId?: string }) => ipcRenderer.invoke('jira:listProjects', args),

  listFavouriteFilters: (args: { siteId: string }) =>
    ipcRenderer.invoke('jira:listFavouriteFilters', args),

  listIssueTypes: (args: { projectIdOrKey: string; siteId?: string }) =>
    ipcRenderer.invoke('jira:listIssueTypes', args),

  listCreateFields: (args: { projectIdOrKey: string; issueTypeId: string; siteId?: string }) =>
    ipcRenderer.invoke('jira:listCreateFields', args),

  listPriorities: (args?: { siteId?: string }) => ipcRenderer.invoke('jira:listPriorities', args),

  listAssignableUsers: (args: { key: string; query?: string; siteId?: string }) =>
    ipcRenderer.invoke('jira:listAssignableUsers', args),
  listAssignableUsersForProject: (args: {
    projectIdOrKey: string
    query?: string
    siteId?: string
  }) => ipcRenderer.invoke('jira:listAssignableUsersForProject', args),
  searchUsers: (args?: { query?: string; siteId?: string }) =>
    ipcRenderer.invoke('jira:searchUsers', args),

  listTransitions: (args: { key: string; siteId?: string; strict?: boolean }) =>
    ipcRenderer.invoke('jira:listTransitions', args),
  getProjectStatusOrder: (args: {
    projectKey: string
    siteId?: string
  }): Promise<JiraProjectStatusOrder> => ipcRenderer.invoke('jira:getProjectStatusOrder', args)
} satisfies PreloadApi['jira']
