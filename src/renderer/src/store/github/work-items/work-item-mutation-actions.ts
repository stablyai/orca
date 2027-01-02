import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { toast } from 'sonner'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { getTaskSourceCacheScope } from '#shared/work-items/task-source-context'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { githubTaskIdentity } from '@/lib/work-items/github/github-task-target'
import { repoMatchesHostIdentity } from '../../repos/repo-host-identity'
import {
  evictRepoCacheEntries,
  repoCacheEviction,
  type RepoCacheEviction
} from '../cache/cache-identity'
import { ERROR_TOAST_DURATION } from '../cache/cache-policy'
import {
  clearInflightWorkItemsForRepo,
  confirmedIssueEdits
} from '../requests/request-coordination'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { applyTaskChange } from '../task-records/task-change'

// Why: the row's own host is the bucket to drop; a same-id twin on another host keeps its own.
function repoCacheEvictionForRow(
  state: AppState,
  repoId: string,
  repoPath: string | undefined,
  hostId?: ExecutionHostId
): RepoCacheEviction {
  const row = hostId ? undefined : findRepoForGitHubOwner(state, repoId, repoPath ?? '')
  const evictedHostId = hostId ?? (row ? getRepoExecutionHostId(row) : null)
  return repoCacheEviction(state.repos, repoId, repoPath, evictedHostId)
}

export const createWorkItemMutationActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  GitHubSlice,
  | 'patchWorkItem'
  | 'applyConfirmedIssueChange'
  | 'setIssueSourcePreference'
  | 'evictGitHubRepoCaches'
> => ({
  patchWorkItem: (itemId, patch, repoId, options) => {
    set((s) => {
      const nextCache = { ...s.workItemsCache }
      let changed = false
      const sourceScope =
        options?.sourceContext?.provider === 'github'
          ? getTaskSourceCacheScope(options.sourceContext)
          : null
      const repositoryKey = options?.ownerRepo ? githubRepoIdentityKey(options.ownerRepo) : null
      for (const key of Object.keys(nextCache)) {
        // Why: don't patch another host/account's visually identical issue/PR cache entry.
        if (sourceScope && key !== sourceScope && !key.startsWith(`${sourceScope}::`)) {
          continue
        }
        const entry = nextCache[key]
        if (!entry?.data) {
          continue
        }
        // Why: issue/PR ids are only unique within a repo; cross-repo views can share `pr:42`.
        const idx = entry.data.findIndex((item) => {
          if (item.id !== itemId || (repoId && item.repoId !== repoId)) {
            return false
          }
          if (!repositoryKey) {
            return true
          }
          const itemRepository = parseGitHubIssueOrPRLink(item.url)?.slug ?? item.prRepo
          return (
            itemRepository !== undefined && githubRepoIdentityKey(itemRepository) === repositoryKey
          )
        })
        if (idx === -1) {
          continue
        }
        const updatedItems = [...entry.data]
        const row = updatedItems[idx]
        updatedItems[idx] = { ...row, ...(typeof patch === 'function' ? patch(row) : patch) }
        nextCache[key] = { ...entry, data: updatedItems }
        changed = true
      }
      return changed ? { workItemsCache: nextCache } : s
    })
  },

  applyConfirmedIssueChange: (item, change) => {
    const identity = githubTaskIdentity(item)
    const edited: AppState['issueCache'] = {}
    for (const [key, entry] of Object.entries(get().issueCache)) {
      if (entry.data && githubTaskIdentity(entry.data) === identity) {
        const data = applyTaskChange(entry.data, change)
        confirmedIssueEdits.add(data)
        edited[key] = { ...entry, data }
      }
    }
    if (Object.keys(edited).length > 0) {
      set((s) => ({ issueCache: { ...s.issueCache, ...edited } }))
    }
  },

  setIssueSourcePreference: async (repoId, _repoPath, preference, hostId) => {
    const repo = get().repos.find((row) => repoMatchesHostIdentity(row, repoId, hostId))
    if (!repo) {
      return
    }
    const issueSourcePreference = preference === 'auto' ? undefined : preference
    const owner = get().githubSourceCollections
    const write = owner.begin(repo, issueSourcePreference)
    set((s) => ({
      repos: s.repos.map((row) =>
        repoMatchesHostIdentity(row, repoId, hostId) ? { ...row, issueSourcePreference } : row
      ),
      workItemsInvalidationNonce: s.workItemsInvalidationNonce + 1
    }))
    const saved = await get().updateRepo(repoId, { issueSourcePreference }, { hostId })
    owner.settle(write, saved)
    if (!saved) {
      toast.error(
        translate('auto.store.slices.github.d49ef4b944', 'Failed to save issue-source preference'),
        { duration: ERROR_TOAST_DURATION }
      )
    }
  },

  evictGitHubRepoCaches: (repoId, repoPath, hostId) => {
    const eviction = repoCacheEvictionForRow(get(), repoId, repoPath, hostId)
    clearInflightWorkItemsForRepo(eviction)
    set((s) => {
      const workItems = evictRepoCacheEntries(s.workItemsCache, eviction)
      const prs = evictRepoCacheEntries(s.prCache, eviction)
      const issues = evictRepoCacheEntries(s.issueCache, eviction)
      const checks = evictRepoCacheEntries(s.checksCache, eviction)
      const comments = evictRepoCacheEntries(s.commentsCache, eviction)
      const uncachedPosted = evictRepoCacheEntries(s.uncachedPostedPRComments, eviction)
      const updates: Partial<AppState> = {}

      if (workItems.evicted) {
        updates.workItemsCache = workItems.cache
        updates.workItemsInvalidationNonce = s.workItemsInvalidationNonce + 1
      }
      if (prs.evicted) {
        updates.prCache = prs.cache
      }
      if (issues.evicted) {
        updates.issueCache = issues.cache
      }
      if (checks.evicted) {
        updates.checksCache = checks.cache
      }
      if (comments.evicted) {
        updates.commentsCache = comments.cache
      }
      if (uncachedPosted.evicted) {
        updates.uncachedPostedPRComments = uncachedPosted.cache
      }

      return updates
    })
  }
})
