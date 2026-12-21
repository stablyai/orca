import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import { createJiraIssuePatchAction } from './jira-issue-patch-action'
import { jiraStatusUpdate } from './jira-read-coordination'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import type { JiraSlice, JiraSliceGet, JiraSliceSet } from './jira-slice-contract'

// Mirrors the failed status read so cards leave "Checking" and show disconnected.
function settleFailedJiraStatusCheck(set: JiraSliceSet, get: JiraSliceGet): void {
  const state = get()
  const contextKey = getProviderRuntimeContextKey(state.settings)
  if (state.jiraStatusContextKey !== contextKey || state.jiraStatus.connected) {
    set(jiraStatusUpdate(state, contextKey, { connected: false, viewer: null }))
  } else if (!state.jiraStatusChecked) {
    set({ jiraStatusChecked: true, jiraStatusContextKey: contextKey })
  }
}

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
      'confirmJiraConnection',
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
      checkJiraConnection: () => settleFailedJiraStatusCheck(set, get),
      confirmJiraConnection: () => false,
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
