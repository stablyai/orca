import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type {
  LinearIssueLease,
  LinearIssueRead,
  LinearIssueView
} from './linear-issue-read-lifecycle'
import type { LinearLazyActions } from './linear-lazy-actions-impl'
import type { LinearSlice } from './linear-slice-contract'

function createLazyLinearIssueRead<T>(
  loadRead: () => Promise<LinearIssueRead<T>>
): LinearIssueRead<T> {
  return {
    acquire: (isLive) => {
      let released = false
      let loadError: unknown
      let hasLoadError = false
      let innerLease: LinearIssueLease<T> | null = null
      let innerUnsub: (() => void) | null = null
      const listeners = new Set<() => void>()
      const readyWaiters: (() => void)[] = []

      const notify = () => {
        for (const listener of Array.from(listeners)) {
          listener()
        }
      }
      const flushReadyWaiters = () => {
        for (const resolve of readyWaiters.splice(0)) {
          resolve()
        }
      }

      void loadRead().then(
        (read) => {
          if (released) {
            return
          }
          innerLease = read.acquire(isLive)
          innerUnsub = innerLease.subscribe(notify)
          flushReadyWaiters()
          notify()
        },
        (error) => {
          if (released) {
            return
          }
          hasLoadError = true
          loadError = error
          flushReadyWaiters()
          notify()
        }
      )

      const currentView = (): LinearIssueView<T> => {
        if (innerLease) {
          return innerLease.currentView()
        }
        if (released) {
          return { kind: 'abandoned', data: null }
        }
        if (hasLoadError) {
          return { kind: 'error', error: loadError, data: null }
        }
        return { kind: 'loading', data: null }
      }

      return {
        currentView,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        commit: (view, previous, reduce) =>
          innerLease ? innerLease.commit(view, previous, reduce) : previous,
        waitForCurrentTerminal: async () => {
          if (!innerLease && !released && !hasLoadError) {
            await new Promise<void>((resolve) => {
              readyWaiters.push(resolve)
            })
          }
          if (innerLease) {
            return innerLease.waitForCurrentTerminal()
          }
          return currentView()
        },
        release: () => {
          if (released) {
            return
          }
          released = true
          innerUnsub?.()
          innerUnsub = null
          innerLease?.release()
          flushReadyWaiters()
        }
      }
    }
  }
}

export const createLinearSlice: StateCreator<AppState, [], [], LinearSlice> = (set, get) => {
  let loaded: LinearLazyActions | null = null
  let pending: Promise<LinearLazyActions> | null = null

  const loadActions = (): Promise<LinearLazyActions> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!pending) {
      pending = import('./linear-lazy-actions-impl').then(({ createLinearLazyActions }) => {
        loaded = createLinearLazyActions(set, get)
        return loaded
      })
    }
    return pending
  }

  return {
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
    checkLinearConnection: async (force) => (await loadActions()).checkLinearConnection(force),
    connectLinear: async (apiKey) => (await loadActions()).connectLinear(apiKey),
    testLinearConnection: async (workspaceId) =>
      (await loadActions()).testLinearConnection(workspaceId),
    selectLinearWorkspace: async (workspaceId) =>
      (await loadActions()).selectLinearWorkspace(workspaceId),
    disconnectLinear: async () => (await loadActions()).disconnectLinear(),
    disconnectLinearWorkspace: async (workspaceId) =>
      (await loadActions()).disconnectLinearWorkspace(workspaceId),
    fetchLinearIssue: (id, workspaceId, options) =>
      loaded
        ? loaded.fetchLinearIssue(id, workspaceId, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) => a.fetchLinearIssue(id, workspaceId, options))
          ),
    refreshLinearIssue: (id, workspaceId, options) =>
      loaded
        ? loaded.refreshLinearIssue(id, workspaceId, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) => a.refreshLinearIssue(id, workspaceId, options))
          ),
    getCachedLinearIssues: (args, options) =>
      loaded ? loaded.getCachedLinearIssues(args, options) : null,
    prefetchLinearIssues: (args, options) => {
      if (loaded) {
        loaded.prefetchLinearIssues(args, options)
        return
      }
      void loadActions().then((a) => a.prefetchLinearIssues(args, options))
    },
    searchLinearIssues: (query, limit, options) =>
      loaded
        ? loaded.searchLinearIssues(query, limit, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) => a.searchLinearIssues(query, limit, options))
          ),
    listLinearIssues: (args, options) =>
      loaded
        ? loaded.listLinearIssues(args, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) => a.listLinearIssues(args, options))
          ),
    invalidateLinearIssueLists: (options) => {
      if (loaded) {
        loaded.invalidateLinearIssueLists(options)
        return
      }
      if (Object.keys(get().linearListCache).length > 0) {
        void loadActions().then((a) => a.invalidateLinearIssueLists(options))
      }
    },
    getCachedLinearTeams: (workspaceId, options) =>
      loaded ? loaded.getCachedLinearTeams(workspaceId, options) : null,
    listLinearTeams: async (workspaceId, options) =>
      (await loadActions()).listLinearTeams(workspaceId, options),
    getCachedLinearProjects: (query, limit, workspaceId, options) =>
      loaded ? loaded.getCachedLinearProjects(query, limit, workspaceId, options) : null,
    listLinearProjects: async (query, limit, workspaceId, options) =>
      (await loadActions()).listLinearProjects(query, limit, workspaceId, options),
    fetchLinearProject: async (id, workspaceId, options) =>
      (await loadActions()).fetchLinearProject(id, workspaceId, options),
    listLinearProjectIssues: (projectId, workspaceId, limit, options) =>
      loaded
        ? loaded.listLinearProjectIssues(projectId, workspaceId, limit, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) =>
              a.listLinearProjectIssues(projectId, workspaceId, limit, options)
            )
          ),
    getCachedLinearCustomViews: (model, limit, workspaceId, options) =>
      loaded ? loaded.getCachedLinearCustomViews(model, limit, workspaceId, options) : null,
    listLinearCustomViews: async (model, limit, workspaceId, options) =>
      (await loadActions()).listLinearCustomViews(model, limit, workspaceId, options),
    fetchLinearCustomView: async (viewId, workspaceId, model, options) =>
      (await loadActions()).fetchLinearCustomView(viewId, workspaceId, model, options),
    listLinearCustomViewIssues: (viewId, workspaceId, limit, options) =>
      loaded
        ? loaded.listLinearCustomViewIssues(viewId, workspaceId, limit, options)
        : createLazyLinearIssueRead(() =>
            loadActions().then((a) =>
              a.listLinearCustomViewIssues(viewId, workspaceId, limit, options)
            )
          ),
    listLinearCustomViewProjects: async (viewId, workspaceId, limit, options) =>
      (await loadActions()).listLinearCustomViewProjects(viewId, workspaceId, limit, options),
    patchLinearIssue: (issueId, patch, options) => {
      if (loaded) {
        loaded.patchLinearIssue(issueId, patch, options)
        return
      }
      const state = get()
      if (
        Object.keys(state.linearIssueCache).length === 0 &&
        Object.keys(state.linearSearchCache).length === 0 &&
        Object.keys(state.linearListCache).length === 0 &&
        Object.keys(state.linearProjectIssueCache).length === 0 &&
        Object.keys(state.linearCustomViewIssueCache).length === 0
      ) {
        return
      }
      void loadActions().then((a) => a.patchLinearIssue(issueId, patch, options))
    }
  }
}
