import type { StateCreator } from 'zustand'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import { createJiraIssuePatchAction } from './jira-issue-patch-action'
import { jiraStatusUpdate } from './jira-read-coordination'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import type { JiraSlice } from './jira-slice-contract'

// Mirrors the failed status read so cards leave "Checking" and show disconnected.
function settleFailedJiraStatusCheck(set: AppStoreSet, get: AppStoreGet): void {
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
  ...createDeferredJiraActions(set, get),
  ...createJiraIssuePatchAction(set)
})

function createDeferredJiraActions(set: AppStoreSet, get: AppStoreGet) {
  const deferred = deferAsyncActions(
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
      checkJiraConnection: () => settleFailedJiraStatusCheck(set, get),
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
  )
  // Read when the user acts: an API token must never follow a default-host switch made during the load.
  const source = () => defaultScopeSource(get().settings)
  return {
    ...deferred,
    connectJira: (args) => deferred.connectJira(source(), args),
    testJiraConnection: (siteId) => deferred.testJiraConnection(source(), siteId),
    selectJiraSite: (siteId) => deferred.selectJiraSite(source(), siteId),
    disconnectJira: (siteId) => deferred.disconnectJira(source(), siteId)
  } satisfies Partial<JiraSlice>
}
