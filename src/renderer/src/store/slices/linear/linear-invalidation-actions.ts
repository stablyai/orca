import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { LinearFetchOptions, LinearSlice } from './linear-slice-contract'
import { patchLinearIssueCollectionCache } from './linear-cache'
import { publishLinearIssuePatch } from './linear-issue-read-lifecycle'
import { evictLinearScopeCaches, invalidateLinearCaches } from './linear-slice-request-state'
import {
  getLinearReadScope,
  linearHostScope,
  canPublishLinearScopeCache
} from './linear-slice-scope'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createLinearInvalidationActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<LinearSlice, 'invalidateLinearIssueLists' | 'patchLinearIssue' | 'forgetLinearReads'> {
  return {
    forgetLinearReads: (target) => {
      const scope = linearHostScope(target)
      set(evictLinearScopeCaches(get(), scope))
      invalidateLinearCaches(scope)
    },

    invalidateLinearIssueLists: (options?: Pick<LinearFetchOptions, 'sourceContext' | 'scope'>) => {
      const scope = options?.scope ?? getLinearReadScope(get().settings, options?.sourceContext)
      if (!canPublishLinearScopeCache(scope, get().settings)) {
        return
      }
      // Invalidate only scoped attribute-filtered lists so TaskPage refetches without wiping searches/unrelated collections.
      set((s) => {
        const nextListCache = { ...s.linearListCache }
        let changed = false
        for (const key of Object.keys(nextListCache)) {
          const parts = key.split('::')
          // Cache keys end with the attribute signature; unfiltered entries end empty.
          const attributeSignature = parts.at(-1) ?? ''
          if (!attributeSignature) {
            continue
          }
          if (scope.cachePrefix) {
            if (!key.startsWith(`${scope.cachePrefix}::`)) {
              continue
            }
          } else if (parts[1] !== 'list') {
            // Why: unscoped invalidation must not touch other runtimes' scoped list keys.
            continue
          }
          delete nextListCache[key]
          // The active owned read coalesces its settlement replacement.
          changed = true
        }
        if (!changed) {
          return s
        }
        return {
          linearListCache: nextListCache
        }
      })
    },

    patchLinearIssue: (issueId: string, patch: Partial<LinearIssue>, options) => {
      const scope = options?.scope ?? getLinearReadScope(get().settings, options?.sourceContext)
      const canPatchCacheKey = (key: string): boolean =>
        canPublishLinearScopeCache(scope, get().settings) &&
        (scope.cachePrefix ? key.startsWith(`${scope.cachePrefix}::`) : !key.startsWith('linear:'))
      set((s) => {
        let changed = false

        const nextIssueCache = { ...s.linearIssueCache }
        for (const [key, issueEntry] of Object.entries(nextIssueCache)) {
          if (!canPatchCacheKey(key) || issueEntry?.data?.id !== issueId) {
            continue
          }
          // Zero fetchedAt forces next issue read through IPC instead of stale optimistic cache.
          nextIssueCache[key] = {
            ...issueEntry,
            data: { ...issueEntry.data, ...patch },
            fetchedAt: 0
          }
          changed = true
        }

        const nextSearchCache = { ...s.linearSearchCache }
        for (const key of Object.keys(nextSearchCache)) {
          const entry = nextSearchCache[key]
          if (!canPatchCacheKey(key) || !entry?.data) {
            continue
          }
          if (!entry.data.some((item) => item.id === issueId)) {
            continue
          }
          const updatedItems = entry.data.map((item) =>
            item.id === issueId ? { ...item, ...patch } : item
          )
          nextSearchCache[key] = { ...entry, data: updatedItems }
          changed = true
        }

        const nextListCache = patchLinearIssueCollectionCache(
          s.linearListCache,
          issueId,
          patch,
          canPatchCacheKey
        )
        if (nextListCache.changed) {
          changed = true
        }

        const nextProjectIssueCache = patchLinearIssueCollectionCache(
          s.linearProjectIssueCache,
          issueId,
          patch,
          canPatchCacheKey
        )
        if (nextProjectIssueCache.changed) {
          changed = true
        }

        const nextCustomViewIssueCache = patchLinearIssueCollectionCache(
          s.linearCustomViewIssueCache,
          issueId,
          patch,
          canPatchCacheKey
        )
        if (nextCustomViewIssueCache.changed) {
          changed = true
        }

        return changed
          ? {
              linearIssueCache: nextIssueCache,
              linearSearchCache: nextSearchCache,
              linearListCache: nextListCache.changed ? nextListCache.cache : s.linearListCache,
              linearProjectIssueCache: nextProjectIssueCache.changed
                ? nextProjectIssueCache.cache
                : s.linearProjectIssueCache,
              linearCustomViewIssueCache: nextCustomViewIssueCache.changed
                ? nextCustomViewIssueCache.cache
                : s.linearCustomViewIssueCache
            }
          : s
      })
      publishLinearIssuePatch(scope, issueId, patch)
    }
  }
}
