// Cross-repo review attachment holds and cross-platform file-link path containment for bot cleanup.
import { botItemPrRefOfUrl } from '#shared/bots/items/bot-items'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId
} from '#shared/execution-host/execution-host'
import { getGitHubPRCacheKeyCandidates } from '#shared/github/cache/github-cache-key'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import { getReadonlyWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachment, Worktree } from '#shared/worktree/types'
import { HOST_PR_BACKFILL_TTL_MS } from '../../../github/pull-requests/refresh/host-pr-cache-backfill'
import { cachedGitHubPRUrl } from '../../../github/pull-requests/refresh/host-pr-cache-read'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from '../../../bots/items/bot-item-file-path-containment'

export { normalizePathForContainment } from '../../../bots/items/bot-item-file-path-containment'

type WorktreeReviewView = Pick<
  Worktree,
  | 'branch'
  | 'linkedPR'
  | 'suppressedGitHubPR'
  | 'linkedItems'
  | 'linkedWorkItem'
  | 'linkedTaskSourceContext'
  | 'linkedGitLabMR'
  | 'linkedBitbucketPR'
  | 'linkedAzureDevOpsPR'
  | 'linkedGiteaPR'
>

export function toWorktreeReviewView(
  branch: string,
  meta: Partial<Omit<WorktreeReviewView, 'branch'>> | undefined
): WorktreeReviewView {
  return {
    branch,
    linkedPR: meta?.linkedPR ?? null,
    suppressedGitHubPR: meta?.suppressedGitHubPR,
    linkedItems: meta?.linkedItems,
    linkedWorkItem: meta?.linkedWorkItem,
    linkedTaskSourceContext: meta?.linkedTaskSourceContext,
    linkedGitLabMR: meta?.linkedGitLabMR,
    linkedBitbucketPR: meta?.linkedBitbucketPR,
    linkedAzureDevOpsPR: meta?.linkedAzureDevOpsPR,
    linkedGiteaPR: meta?.linkedGiteaPR
  }
}

type GitHubRepoIdentity = { host: string; owner: string; repo: string }
type GitHubPrIdentity = GitHubRepoIdentity & { number: number }

function isSameGitHubRepo(a: GitHubRepoIdentity, b: GitHubRepoIdentity): boolean {
  return a.host === b.host && a.owner === b.owner && a.repo === b.repo
}

function parseGitHubPrUrl(raw: string | undefined): GitHubPrIdentity | null {
  if (!raw) {
    return null
  }
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null
    }
    const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/i.exec(
      url.pathname.replace(/\/+$/, '')
    )
    if (!match) {
      return null
    }
    const number = Number(match[3])
    if (!Number.isSafeInteger(number) || number <= 0) {
      return null
    }
    return {
      host: url.hostname.toLowerCase(),
      owner: match[1].toLowerCase(),
      repo: match[2].toLowerCase(),
      number
    }
  } catch {
    return null
  }
}

function attachmentSourceContextRepo(attachment: WorkspaceAttachment): GitHubRepoIdentity | null {
  const identity = attachment.taskSourceContext?.providerIdentity
  if (!identity || identity.provider !== 'github') {
    return null
  }
  const owner = identity.owner?.trim().toLowerCase()
  const repo = identity.repo?.trim().toLowerCase()
  if (!owner || !repo) {
    return null
  }
  const host = (identity.host?.trim() || 'github.com').toLowerCase()
  return { host, owner, repo }
}

function readCachedReviewPREntry(
  worktree: WorktreeReviewView,
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  prCache: PRCacheView<PRInfo>
): { pr: PRInfo; fetchedAt?: number } | null {
  const pr = readWorkspaceReviewPR(worktree, repo, prCache)
  if (!pr) {
    return null
  }
  const branch = worktree.branch.replace(/^refs\/heads\//, '')
  const keys = getGitHubPRCacheKeyCandidates(repo, branch)
  const lookup =
    !getRepoRoutingConnectionId(repo) && !repo.executionHostId ? keys : keys.slice(0, 1)
  const entry = lookup.map((key) => prCache[key]).find((candidate) => candidate != null)
  const fetchedAt =
    entry && 'fetchedAt' in entry && typeof entry.fetchedAt === 'number'
      ? entry.fetchedAt
      : undefined
  return { pr, fetchedAt }
}

type ReviewPRRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>
type ReadPrVerifiedAt = (repo: ReviewPRRepo, branch: string, prNumber: number) => number | undefined

function isCachedClosedPRFresh(
  cachedEntry: { pr: PRInfo; fetchedAt?: number },
  repo: ReviewPRRepo,
  branch: string,
  now?: number,
  readPrVerifiedAt?: ReadPrVerifiedAt
): boolean {
  const fetchedAt =
    typeof cachedEntry.fetchedAt === 'number' && Number.isFinite(cachedEntry.fetchedAt)
      ? cachedEntry.fetchedAt
      : -Infinity
  const verifiedAt = readPrVerifiedAt?.(repo, branch, cachedEntry.pr.number) ?? -Infinity
  const freshestAt = Math.max(fetchedAt, verifiedAt)
  return Number.isFinite(freshestAt) && (now ?? Date.now()) - freshestAt < HOST_PR_BACKFILL_TTL_MS
}

/** True when an unlinked cached closed PR with a pinned URL has aged past the closed-PR verification TTL. */
export function hasStaleUnlinkedClosedPR(
  worktree: WorktreeReviewView,
  repo: ReviewPRRepo,
  prCache: PRCacheView<PRInfo>,
  now?: number,
  readPrVerifiedAt?: ReadPrVerifiedAt
): boolean {
  if (typeof worktree.linkedPR === 'number' && worktree.linkedPR > 0) {
    return false
  }
  const cachedEntry = readCachedReviewPREntry(worktree, repo, prCache)
  return (
    cachedEntry?.pr.state === 'closed' &&
    cachedGitHubPRUrl(cachedEntry.pr) !== undefined &&
    !isCachedClosedPRFresh(cachedEntry, repo, worktree.branch, now, readPrVerifiedAt)
  )
}

type SettledPR = { number: number; address: GitHubPrIdentity | null }

/** True when every identity field the attachment carries names the settled PR. */
function namesSettledPR(
  attachment: WorkspaceAttachment,
  repo: ReviewPRRepo,
  settled: SettledPR
): boolean {
  const { repoId, taskSourceContext, url } = attachment
  if (attachment.number !== settled.number) {
    return false
  }
  if (repoId !== undefined && repoId !== repo.id) {
    return false
  }
  if (taskSourceContext?.repoId && taskSourceContext.repoId !== repo.id) {
    return false
  }
  if (taskSourceContext?.hostId && taskSourceContext.hostId !== getRepoExecutionHostId(repo)) {
    return false
  }
  const sourceRepo = attachmentSourceContextRepo(attachment)
  if (sourceRepo && !(settled.address && isSameGitHubRepo(sourceRepo, settled.address))) {
    return false
  }
  if (url === undefined) {
    return true
  }
  const address = parseGitHubPrUrl(url)
  return (
    address !== null &&
    settled.address !== null &&
    isSameGitHubRepo(address, settled.address) &&
    address.number === settled.address.number
  )
}

/** True for a PR the user unlinked, when nothing but its number identifies it. */
function isUnlinkedByNumber(
  worktree: WorktreeReviewView,
  attachment: WorkspaceAttachment
): boolean {
  return (
    isGitHubPRSuppressed(worktree, attachment.number) &&
    !attachment.repoId &&
    !attachment.url &&
    !attachment.taskSourceContext
  )
}

/**
 * Fail-closed check for open, draft, stale-closed, uncached, non-GitHub, or cross-repo review holds.
 * A secondary review attachment is considered settled ONLY when every present identity field
 * (`provider`, `number`, `repoId`, `taskSourceContext`, `url`) proves it is the exact same
 * verified merged or freshly-confirmed closed GitHub PR as the branch's cached PR.
 */
export function hasOpenOrUnverifiedReviewHold(args: {
  worktree: WorktreeReviewView
  repo: ReviewPRRepo
  prCache: PRCacheView<PRInfo>
  now?: number
  readPrVerifiedAt?: ReadPrVerifiedAt
}): boolean {
  const { worktree, repo, prCache, now, readPrVerifiedAt } = args
  const cached = readCachedReviewPREntry(worktree, repo, prCache)
  // A merged PR cannot reopen; a closed PR can reopen remotely and must be freshly verified within TTL.
  const cachedIsSettled =
    cached?.pr.state === 'merged' ||
    (cached?.pr.state === 'closed' &&
      isCachedClosedPRFresh(cached, repo, worktree.branch, now, readPrVerifiedAt))
  if (cached && !cachedIsSettled) {
    return true
  }
  const settled: SettledPR | null = cached && {
    number: cached.pr.number,
    address: parseGitHubPrUrl(cached.pr.url)
  }

  const { linkedPR } = worktree
  if (
    typeof linkedPR === 'number' &&
    linkedPR > 0 &&
    !isGitHubPRSuppressed(worktree, linkedPR) &&
    settled?.number !== linkedPR
  ) {
    return true
  }

  return getReadonlyWorkspaceAttachments(worktree).some((attachment) => {
    if (attachment.type !== 'pr' && attachment.type !== 'mr') {
      return false
    }
    if (attachment.provider !== 'github') {
      return true
    }
    if (isUnlinkedByNumber(worktree, attachment)) {
      return false
    }
    return !settled || !namesSettledPR(attachment, repo, settled)
  })
}

function addPrUrlAndCanonicalRef(refs: Set<string>, rawUrl: string): void {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return
  }
  refs.add(trimmed)
  const canonical = botItemPrRefOfUrl(trimmed)
  if (canonical) {
    refs.add(canonical)
  }
}

/** Collects canonical (`owner/repo#n`) and URL PR refs a worktree can match in `item_links(kind='pr'|'url')`. */
export function collectWorktreePrItemRefs(
  worktree: WorktreeReviewView,
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  prCache: PRCacheView<PRInfo>
): string[] {
  const refs = new Set<string>()
  const pr = readWorkspaceReviewPR(worktree, repo, prCache)
  if (pr?.url) {
    addPrUrlAndCanonicalRef(refs, pr.url)
  }
  for (const attachment of getReadonlyWorkspaceAttachments(worktree)) {
    if (attachment.type !== 'pr' && attachment.type !== 'mr') {
      continue
    }
    if (attachment.url) {
      addPrUrlAndCanonicalRef(refs, attachment.url)
    }
    const sourceRepo = attachmentSourceContextRepo(attachment)
    if (sourceRepo && attachment.number !== undefined) {
      refs.add(`${sourceRepo.owner}/${sourceRepo.repo}#${attachment.number}`)
    }
  }
  return [...refs]
}

/** O(worktrees + fileLinks × pathDepth) containment index: which worktrees contain an active bot-item file link. */
export function buildHeldFileWorktreeIds(
  worktrees: readonly { worktreeId: string; path: string }[],
  filePaths: readonly string[]
): ReadonlySet<string> {
  if (worktrees.length === 0 || filePaths.length === 0) {
    return new Set()
  }
  const ancestorKeys = buildHeldFileAncestorKeySet(filePaths)
  const held = new Set<string>()
  for (const wt of worktrees) {
    const key = normalizePathForContainment(wt.path)
    if (key && ancestorKeys.has(key)) {
      held.add(wt.worktreeId)
    }
  }
  return held
}
