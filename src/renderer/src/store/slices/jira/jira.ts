import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { JiraActionsImpl } from './jira-actions-impl'
import type { JiraSlice } from './jira-slice-contract'

export const createJiraSlice: StateCreator<AppState, [], [], JiraSlice> = (set, get) => {
  let loaded: JiraActionsImpl | null = null
  let pending: Promise<JiraActionsImpl> | null = null
  const load = (): Promise<JiraActionsImpl> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    pending ??= import('./jira-actions-impl').then(({ createJiraActionsImpl }) => {
      loaded = createJiraActionsImpl(set, get)
      return loaded
    })
    return pending
  }

  return {
    jiraStatus: { connected: false, viewer: null },
    jiraStatusChecked: false,
    jiraStatusContextKey: null,
    jiraConnectionRevisions: {},
    jiraIssueCache: {},
    jiraIssueSummaryCache: {},
    jiraSearchCache: {},
    checkJiraConnection: async () => (await load()).checkJiraConnection(),
    readJiraStatus: async (sourceContext) => (await load()).readJiraStatus(sourceContext),
    lookupJiraIssueSummary: async (sourceContext, key, siteId, options) =>
      (await load()).lookupJiraIssueSummary(sourceContext, key, siteId, options),
    connectJira: async (args) => (await load()).connectJira(args),
    testJiraConnection: async (siteId) => (await load()).testJiraConnection(siteId),
    selectJiraSite: async (siteId) => (await load()).selectJiraSite(siteId),
    disconnectJira: async (siteId) => (await load()).disconnectJira(siteId),
    fetchJiraIssue: async (key, siteId, options) =>
      (await load()).fetchJiraIssue(key, siteId, options),
    searchJiraIssues: async (jql, limit, options) =>
      (await load()).searchJiraIssues(jql, limit, options),
    listJiraIssues: async (filter, limit, options) =>
      (await load()).listJiraIssues(filter, limit, options),
    // Caches are empty until a Jira read runs, so patching before load is a safe no-op.
    patchJiraIssue: (issueKey, patch, options) => {
      loaded?.patchJiraIssue(issueKey, patch, options)
    }
  }
}
