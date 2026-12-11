import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { JiraLazyActions } from './jira-lazy-actions-impl'
import type { JiraSlice } from './jira-slice-contract'

export const createJiraSlice: StateCreator<AppState, [], [], JiraSlice> = (set, get) => {
  let loaded: JiraLazyActions | null = null
  let pending: Promise<JiraLazyActions> | null = null

  const loadActions = (): Promise<JiraLazyActions> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!pending) {
      pending = import('./jira-lazy-actions-impl').then(({ createJiraLazyActions }) => {
        loaded = createJiraLazyActions(set, get)
        return loaded
      })
    }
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
    checkJiraConnection: async () => (await loadActions()).checkJiraConnection(),
    readJiraStatus: async (sourceContext) => (await loadActions()).readJiraStatus(sourceContext),
    lookupJiraIssueSummary: async (sourceContext, key, siteId, options) =>
      (await loadActions()).lookupJiraIssueSummary(sourceContext, key, siteId, options),
    connectJira: async (args) => (await loadActions()).connectJira(args),
    testJiraConnection: async (siteId) => (await loadActions()).testJiraConnection(siteId),
    selectJiraSite: async (siteId) => (await loadActions()).selectJiraSite(siteId),
    disconnectJira: async (siteId) => (await loadActions()).disconnectJira(siteId),
    fetchJiraIssue: async (key, siteId, options) =>
      (await loadActions()).fetchJiraIssue(key, siteId, options),
    searchJiraIssues: async (jql, limit, options) =>
      (await loadActions()).searchJiraIssues(jql, limit, options),
    listJiraIssues: async (filter, limit, options) =>
      (await loadActions()).listJiraIssues(filter, limit, options),
    patchJiraIssue: (issueKey, patch, options) => {
      if (loaded) {
        loaded.patchJiraIssue(issueKey, patch, options)
        return
      }
      const state = get()
      if (
        Object.keys(state.jiraIssueCache).length === 0 &&
        Object.keys(state.jiraSearchCache).length === 0
      ) {
        return
      }
      void loadActions().then((actions) => actions.patchJiraIssue(issueKey, patch, options))
    }
  }
}
