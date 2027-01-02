import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { onGitHubWorkItemDetailsCacheMutation } from '@/lib/work-items/github/github-work-item-details-cache-events'
import {
  HostedReviewUpdateRequiredError,
  readHostedReviewProperties
} from '@/runtime/source-control/reviews/hosted-review-properties-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import { createListenerSet } from '#shared/collections/listener-set'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeGhAccountBinding } from '#shared/github/accounts/account-binding'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '#shared/rpc-contract/source-control/hosted-review-params'

const HOSTED_REVIEW_ACCESS_CACHE_MAX = 50

export type HostedReviewAccessTarget = HostedReviewPropertiesParams['target']
/** 'legacy': the owner's server can't report access; its older writes still work. */
export type HostedReviewAccess = HostedReviewPropertiesResult | 'legacy'
/** What the review's card said when a read began, to tell whether the review moved since. */
export type HostedReviewCard = { state: string; updatedAt?: string | null; headSha?: string | null }

type HostedReviewAccessEntry = {
  repo: Repo
  target: HostedReviewAccessTarget
  access: HostedReviewAccess | null
  fetchedAt: number
  /** The card `access` was read for, or the running read's while there is one. */
  card: HostedReviewCard
  pending?: Promise<HostedReviewPropertiesResult>
  /** Why the last read failed; empty when there is no reason to show. */
  failed?: string
  /** A change made after the last read began; the next reader owes one fresh read. */
  rereadOwed?: true
}

// Entries are replaced on every write, so useSyncExternalStore snapshots stay stable in between.
export const hostedReviewAccessCache = new Map<string, HostedReviewAccessEntry>()
const listeners = createListenerSet()
const visibleReaders = new Map<string, number>()

/** The account is part of the key, so one account's permissions are never shown to another. */
export function getHostedReviewPropertiesCacheKey(
  repo: Repo,
  target: HostedReviewAccessTarget
): string {
  return JSON.stringify([
    getRepoExecutionHostId(repo),
    repo.id,
    target.provider,
    target.number,
    ...(target.provider === 'github'
      ? [githubRepoIdentityKey(target.prRepo), normalizeGhAccountBinding(repo.ghAccount)]
      : [target.projectRef.host.toLowerCase(), target.projectRef.path.toLowerCase()])
  ])
}

export function subscribeHostedReviewAccess(key: string, listener: () => void): () => void {
  installMutationListeners()
  const unsubscribe = listeners.subscribe(listener)
  visibleReaders.set(key, (visibleReaders.get(key) ?? 0) + 1)
  return () => {
    unsubscribe()
    const left = (visibleReaders.get(key) ?? 0) - 1
    if (left > 0) {
      visibleReaders.set(key, left)
    } else {
      visibleReaders.delete(key)
    }
  }
}

export function hasVisibleHostedReviewAccessReader(key: string): boolean {
  return visibleReaders.has(key)
}

function writeEntry(key: string, entry: HostedReviewAccessEntry): void {
  // Reinserted as most recent; Map order supplies the eviction order.
  hostedReviewAccessCache.delete(key)
  hostedReviewAccessCache.set(key, entry)
  for (const oldest of hostedReviewAccessCache.keys()) {
    if (hostedReviewAccessCache.size <= HOSTED_REVIEW_ACCESS_CACHE_MAX) {
      break
    }
    // Dropping one on screen would make its view read again, which drops the next one.
    if (!visibleReaders.has(oldest)) {
      hostedReviewAccessCache.delete(oldest)
    }
  }
  listeners.notify()
}

/** A project's account can change while its read runs; the answer then belongs to the other account. */
function isStillSameAccount(key: string, repo: Repo, target: HostedReviewAccessTarget): boolean {
  const hostId = getRepoExecutionHostId(repo)
  const live = useAppStore
    .getState()
    .repos.find((row) => row.id === repo.id && getRepoExecutionHostId(row) === hostId)
  return !live || getHostedReviewPropertiesCacheKey(live, target) === key
}

/** Replaces any running read, whose late answer is then ignored. Failures keep the last known access. */
export async function startHostedReviewAccessRead(
  repo: Repo,
  target: HostedReviewAccessTarget,
  card: HostedReviewCard,
  userAction = false
): Promise<void> {
  const key = getHostedReviewPropertiesCacheKey(repo, target)
  const previous = hostedReviewAccessCache.get(key)
  const { githubTaskCache } = useAppStore.getState()
  const binding = githubTaskCache.capture(repo)
  const pending = readHostedReviewProperties(repo, target, { userAction })
  const base = { repo, target, card, access: previous?.access ?? null }
  writeEntry(key, { ...base, fetchedAt: previous?.fetchedAt ?? 0, pending })
  let access: HostedReviewAccess | null = null
  let failed = ''
  try {
    access = await pending
  } catch (error) {
    access = error instanceof HostedReviewUpdateRequiredError ? 'legacy' : null
    failed = readIpcErrorDetail(error) ?? ''
  }
  const current = hostedReviewAccessCache.get(key)
  if (current?.pending !== pending) {
    return
  }
  if (!access || !isStillSameAccount(key, repo, target)) {
    writeEntry(key, { ...current, pending: undefined, failed })
  } else if (binding && !githubTaskCache.current(binding)) {
    // The account, folder or computer changed and came back, so the other one may have answered.
    retireHostedReviewAccess(key, current)
  } else {
    writeEntry(key, { ...base, access, fetchedAt: Date.now() })
  }
}

/** Keeps what is known, ignores a read that began before the change, and owes a fresh one. */
function retireHostedReviewAccess(key: string, entry: HostedReviewAccessEntry): void {
  writeEntry(key, { ...entry, pending: undefined, rereadOwed: true })
}

/**
 * After a save whose result only the provider knows: views on screen read the review once more, hidden
 * ones on return. GitLab label saves that landed skip this, as the labels are already known.
 */
export function markHostedReviewChanged(
  key: string,
  repo: Repo,
  target: HostedReviewAccessTarget
): void {
  if (target.provider === 'github') {
    // Comes back through the listener below, and reaches the other views of the pull request.
    const { number } = target
    notifyWorkItemDetailsMutation({ repoPath: repo.path, repoId: repo.id, type: 'pr', number })
    return
  }
  const entry = hostedReviewAccessCache.get(key)
  if (entry) {
    retireHostedReviewAccess(key, entry)
  }
}

/** Shows labels the provider confirmed saving, without waiting for the next read. */
export function saveHostedReviewAccessLabels(key: string, labels: HostedReviewLabel[]): void {
  const entry = hostedReviewAccessCache.get(key)
  if (!entry) {
    return
  }
  const access =
    entry.access && entry.access !== 'legacy' ? { ...entry.access, labels } : entry.access
  if (entry.pending) {
    retireHostedReviewAccess(key, { ...entry, access })
  } else {
    writeEntry(key, { ...entry, access })
  }
}

type GitHubMutation = {
  repoPath: string
  repoId?: string
  type: 'issue' | 'pr'
  number: number
}

/** Reviewers, labels or state changed from Tasks, the pull request page or another window. */
function retireChangedPullRequest({ repoPath, repoId, type, number }: GitHubMutation): void {
  if (type !== 'pr') {
    return
  }
  // A copy, because retiring an entry moves it to the end.
  for (const [key, entry] of Array.from(hostedReviewAccessCache)) {
    const sameRepo = repoId ? entry.repo.id === repoId : entry.repo.path === repoPath
    if (sameRepo && entry.target.provider === 'github' && entry.target.number === number) {
      retireHostedReviewAccess(key, entry)
    }
  }
}

let removeMutationListeners: (() => void) | undefined
function installMutationListeners(): void {
  if (removeMutationListeners) {
    return
  }
  const unsubscribes = [
    window.api.gh.onWorkItemMutated(retireChangedPullRequest),
    onGitHubWorkItemDetailsCacheMutation(retireChangedPullRequest)
  ]
  removeMutationListeners = () => unsubscribes.forEach((unsubscribe) => unsubscribe())
}
if (import.meta !== undefined && import.meta.hot) {
  import.meta.hot.dispose(() => removeMutationListeners?.())
}
