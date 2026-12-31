import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'
import { countUnreadWorktreesInBucket, type BucketUnread } from './unread-badge-count'

export type WorktreeCountScope = Parameters<typeof countUnreadWorktreesInBucket>[1]

type WorktreeBuckets = AppState['worktreesByRepo']
type RepoUnread = { bucket: readonly Worktree[] } & BucketUnread

export type RepoUnreadChange = {
  repoId: string
  before: RepoUnread | undefined
  /** Undefined once the repo is gone. */
  after: RepoUnread | undefined
}

type RepoUnreadCounts = {
  total: () => number
  /** Only the repos that have such rows. */
  hiddenUnreadByRepo: ReadonlyMap<string, readonly Worktree[]>
  /** `previousBuckets` is null when every row must be recounted. 'all' when any repo may have changed. */
  update: (
    buckets: WorktreeBuckets,
    previousBuckets: WorktreeBuckets | null,
    scopeOf: () => WorktreeCountScope
  ) => readonly RepoUnreadChange[] | 'all'
}

/** Unread worktrees per repo; a write recounts only the repos whose rows it replaced. */
export function createRepoUnreadCounts(): RepoUnreadCounts {
  const unreadByRepo = new Map<string, RepoUnread>()
  const hiddenUnreadByRepo = new Map<string, readonly Worktree[]>()
  let total = 0

  const setBucket = (
    repoId: string,
    bucket: readonly Worktree[] | undefined,
    scopeOf: () => WorktreeCountScope
  ): RepoUnreadChange => {
    const before = unreadByRepo.get(repoId)
    const after = bucket && { bucket, ...countUnreadWorktreesInBucket(bucket, scopeOf()) }
    total += (after?.count ?? 0) - (before?.count ?? 0)
    if (after) {
      unreadByRepo.set(repoId, after)
    } else {
      unreadByRepo.delete(repoId)
    }
    if (after && after.hiddenUnread.length > 0) {
      hiddenUnreadByRepo.set(repoId, after.hiddenUnread)
    } else {
      hiddenUnreadByRepo.delete(repoId)
    }
    return { repoId, before, after }
  }

  return {
    total: () => total,
    hiddenUnreadByRepo,

    update: (buckets, previousBuckets, scopeOf) => {
      if (buckets === previousBuckets) {
        return []
      }
      const bucketOf = (repoId: string): readonly Worktree[] | undefined =>
        Object.hasOwn(buckets, repoId) ? buckets[repoId] : undefined
      const written = previousBuckets && readRecordChanges(buckets, previousBuckets)
      if (written?.kind === 'addressed') {
        return [...written.keys]
          .filter((repoId) => unreadByRepo.get(repoId)?.bucket !== bucketOf(repoId))
          .map((repoId) => setBucket(repoId, bucketOf(repoId), scopeOf))
      }
      if (!previousBuckets) {
        unreadByRepo.clear()
        hiddenUnreadByRepo.clear()
        total = 0
      }
      for (const repoId in buckets) {
        const bucket = bucketOf(repoId)
        if (unreadByRepo.get(repoId)?.bucket !== bucket) {
          setBucket(repoId, bucket, scopeOf)
        }
      }
      for (const repoId of unreadByRepo.keys()) {
        if (!bucketOf(repoId)) {
          setBucket(repoId, undefined, scopeOf)
        }
      }
      return 'all'
    }
  }
}
