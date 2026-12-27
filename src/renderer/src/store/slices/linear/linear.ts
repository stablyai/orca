import type { StateCreator } from 'zustand'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import { collectionWithWorkspaceError, emptyLinearCollection } from './linear-cache'
import { createLinearCustomViewIssueActions } from './linear-custom-view-issue-actions'
import { createLinearCustomViewListActions } from './linear-custom-view-list-actions'
import { createLinearInvalidationActions } from './linear-invalidation-actions'
import { createLinearIssueCacheActions } from './linear-issue-cache-actions'
import { createLinearIssueDetailActions } from './linear-issue-detail-actions'
import { createLinearIssueListActions } from './linear-issue-list-actions'
import { createLinearProjectIssueActions } from './linear-project-issue-actions'
import { createLinearProjectListActions } from './linear-project-list-actions'
import { createLinearTeamActions } from './linear-team-actions'
import { createLinearStatusActions } from './linear-slice-status-actions'
import { getLinearReadScope } from './linear-slice-scope'
import type { LinearSlice } from './linear-slice-contract'

export const createLinearSlice: StateCreator<AppState, [], [], LinearSlice> = (set, get) => ({
  linearStatus: { connected: false, viewer: null },
  linearStatusObserved: false,
  linearStatusChecked: false,
  linearStatusContextKey: null,
  linearIssueCache: {},
  linearSearchCache: {},
  linearListCache: {},
  linearTeamCache: {},
  linearProjectCache: {},
  linearProjectDetailCache: {},
  linearProjectIssueCache: {},
  linearCustomViewCache: {},
  linearCustomViewDetailCache: {},
  linearCustomViewIssueCache: {},
  linearCustomViewProjectCache: {},
  ...createDeferredLinearActions(set, get),
  // Not deferred: its module already ships at boot, and a failed chunk must not leave status "Checking".
  ...createLinearStatusActions(set, get),
  ...createLinearIssueDetailActions(set, get),
  ...createLinearIssueCacheActions(set, get),
  ...createLinearIssueListActions(set, get),
  ...createLinearTeamActions(set, get),
  ...createLinearProjectListActions(set, get),
  ...createLinearProjectIssueActions(set, get),
  ...createLinearCustomViewListActions(set, get),
  ...createLinearCustomViewIssueActions(set, get),
  ...createLinearInvalidationActions(set, get)
})

function createDeferredLinearActions(set: AppStoreSet, get: AppStoreGet) {
  const deferred = deferAsyncActions(
    () => import('./linear-async-actions').then((m) => m.createLinearAsyncActions(set, get)),
    [
      'testLinearConnection',
      'connectLinear',
      'chooseLinearConnection',
      'selectLinearWorkspace',
      'disconnectLinear',
      'disconnectLinearWorkspace',
      'fetchLinearProject',
      'fetchLinearCustomView',
      'listLinearCustomViewProjects'
    ],
    {
      testLinearConnection: (error) => ({
        ok: false,
        error: error instanceof Error ? error.message : 'Test failed'
      }),
      connectLinear: (error) => ({
        ok: false,
        error: error instanceof Error ? error.message : 'Connection failed'
      }),
      listLinearCustomViewProjects: (error, _viewId, workspaceId) =>
        collectionWithWorkspaceError(emptyLinearCollection(), workspaceId, error)
    }
  )
  // Read when the user acts: an API key must never follow a default-host switch made during the load.
  const scope = () => getLinearReadScope(get().settings)
  return {
    ...deferred,
    testLinearConnection: (workspaceId) => deferred.testLinearConnection(scope(), workspaceId),
    connectLinear: (apiKey) => deferred.connectLinear(scope(), apiKey),
    chooseLinearConnection: (choice) => deferred.chooseLinearConnection(scope(), choice),
    selectLinearWorkspace: (workspaceId) => deferred.selectLinearWorkspace(scope(), workspaceId),
    disconnectLinear: () => deferred.disconnectLinear(scope()),
    disconnectLinearWorkspace: (workspaceId) =>
      deferred.disconnectLinearWorkspace(scope(), workspaceId)
  } satisfies Partial<LinearSlice>
}
