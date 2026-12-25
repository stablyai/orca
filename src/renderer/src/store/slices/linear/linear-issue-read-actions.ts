import type { LinearIssueData } from './linear-issue-read'
import type { LinearIssueRequest } from './linear-issue-read-lifecycle'
import { openLinearIssueRead } from './linear-issue-read'
import {
  canPublishLinearScopeCache,
  getLinearReadScope,
  isCurrentLinearRuntimeContext,
  type LinearReadScope
} from './linear-slice-scope'
import { readLinearAccountStatus } from './linear-slice-status-actions'
import { isFresh, linearIssueReadOutdatesStatus } from './linear-cache'
import type { CacheEntry } from '../../github/cache/cache-model'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function openStoreLinearIssueRead<T extends LinearIssueData>(args: {
  scope: LinearReadScope
  key: string
  workspaceId?: string | null
  identifier?: string
  requests: Map<string, LinearIssueRequest<T>>
  cached: CacheEntry<T> | undefined
  seed?: T
  force?: boolean
  set: AppStoreSet
  get: AppStoreGet
  dispatch: (force: boolean) => Promise<T>
  publish: (data: T) => void
}): LinearIssueRequest<T> {
  const { scope, requests, key, get, set, publish, workspaceId } = args
  const expose = (read: LinearIssueRequest<T>): LinearIssueRequest<T> => ({
    ...read,
    acquire: (isLive = () => true) =>
      read.acquire(
        () =>
          isLive() &&
          (scope.explicitSource ||
            isCurrentLinearRuntimeContext(scope.runtimeContextKey, get().settings))
      )
  })
  const requestKey = JSON.stringify([scope.contextKey, key])
  const existing = requests.get(requestKey)
  if (existing?.contextKey === scope.contextKey) {
    if (args.force) {
      existing.force()
    }
    return expose(existing)
  }
  existing?.abandon()
  let read: LinearIssueRequest<T> | undefined
  read = openLinearIssueRead<T>({
    scope,
    workspaceId,
    identifier: args.identifier,
    workspaces:
      get().linearStatusContextKey === scope.runtimeContextKey ||
      (!scope.explicitSource && !get().linearStatusContextKey)
        ? get().linearStatus.workspaces
        : undefined,
    seed:
      args.seed ??
      (canPublishLinearScopeCache(scope, get().settings) ? (args.cached?.data ?? null) : null),
    cached:
      !args.force &&
      canPublishLinearScopeCache(scope, get().settings) &&
      args.cached &&
      isFresh(args.cached)
        ? (args.seed ?? args.cached.data)
        : undefined,
    dispatch: args.dispatch,
    publish: (data) => {
      if (canPublishLinearScopeCache(scope, get().settings)) {
        publish(data)
      }
    },
    isCurrent: () => scope.isCurrentRuntime() && (!read || requests.get(requestKey) === read),
    remove: () => {
      if (requests.get(requestKey) === read) {
        requests.delete(requestKey)
      }
    },
    onSettled: (data, error) => {
      const defaultScope = getLinearReadScope(get().settings)
      // The status belongs to the default host, whichever source on that host was read.
      if (
        scope.isCurrentRuntime() &&
        scope.runtimeContextKey === defaultScope.runtimeContextKey &&
        linearIssueReadOutdatesStatus(data, error, workspaceId, get().linearStatus)
      ) {
        void readLinearAccountStatus(set, get, defaultScope)
      }
    }
  })
  requests.set(requestKey, read)
  return expose(read)
}
