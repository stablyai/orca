import type { JiraSlice } from './jira-slice-contract'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import { getJiraReadIdentity } from './jira-read-coordination'
import type { AppStoreSet } from '../../types'

export function createJiraIssuePatchAction(set: AppStoreSet): Pick<JiraSlice, 'patchJiraIssue'> {
  return {
    patchJiraIssue: (issueKey, patch, options) => {
      const siteId = options?.siteId ?? patch.siteId
      const matchesIssue = (issue: JiraIssue | null | undefined): boolean =>
        issue?.key === issueKey && (siteId == null || issue.siteId === siteId)
      set((state) => {
        const scope = getJiraReadIdentity(state.settings, options?.sourceContext)
        if (
          !scope.explicitSource &&
          options?.contextKey &&
          options.contextKey !== scope.contextKey
        ) {
          return state
        }
        const canPatchCacheKey = (key: string): boolean =>
          scope.cachePrefix ? key.startsWith(`${scope.cachePrefix}::`) : !key.startsWith('jira:')
        let jiraIssueCache = state.jiraIssueCache
        for (const key of Object.keys(state.jiraIssueCache)) {
          const entry = state.jiraIssueCache[key]
          if (!canPatchCacheKey(key) || !entry?.data || !matchesIssue(entry.data)) {
            continue
          }
          if (jiraIssueCache === state.jiraIssueCache) {
            jiraIssueCache = { ...jiraIssueCache }
          }
          jiraIssueCache[key] = { ...entry, data: { ...entry.data, ...patch }, fetchedAt: 0 }
        }
        let jiraSearchCache = state.jiraSearchCache
        for (const key of Object.keys(state.jiraSearchCache)) {
          const entry = state.jiraSearchCache[key]
          if (!canPatchCacheKey(key) || !entry?.data) {
            continue
          }
          const index = entry.data.findIndex(matchesIssue)
          if (index === -1) {
            continue
          }
          const updatedIssues = [...entry.data]
          updatedIssues[index] = { ...updatedIssues[index], ...patch }
          if (jiraSearchCache === state.jiraSearchCache) {
            jiraSearchCache = { ...jiraSearchCache }
          }
          jiraSearchCache[key] = { ...entry, data: updatedIssues }
        }
        return jiraIssueCache === state.jiraIssueCache && jiraSearchCache === state.jiraSearchCache
          ? state
          : { jiraIssueCache, jiraSearchCache }
      })
    }
  }
}
