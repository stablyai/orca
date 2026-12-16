import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import { createJiraIssuePatchAction } from './jira-issue-patch-action'
import type { JiraSlice } from './jira-slice-contract'

export const createJiraSlice: StateCreator<AppState, [], [], JiraSlice> = (set, get) => ({
  jiraStatus: { connected: false, viewer: null },
  jiraStatusChecked: false,
  jiraStatusContextKey: null,
  jiraConnectionRevisions: {},
  jiraIssueCache: {},
  jiraIssueSummaryCache: {},
  jiraSearchCache: {},
  ...deferAsyncActions(
    () => import('./jira-async-actions').then((m) => m.createJiraAsyncActions(set, get)),
    [
      'checkJiraConnection',
      'readJiraStatus',
      'connectJira',
      'testJiraConnection',
      'selectJiraSite',
      'disconnectJira',
      'lookupJiraIssueSummary',
      'fetchJiraIssue',
      'searchJiraIssues',
      'listJiraIssues'
    ],
    {
      checkJiraConnection: () => undefined,
      connectJira: (error) => ({
        ok: false,
        error: error instanceof Error ? error.message : 'Connection failed'
      }),
      testJiraConnection: (error) => ({
        ok: false,
        error: error instanceof Error ? error.message : 'Test failed'
      }),
      fetchJiraIssue: () => null
    }
  ),
  ...createJiraIssuePatchAction(set)
})
