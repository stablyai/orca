// Cross-repo review attachment holds and cross-platform file-link path containment for bot cleanup.
import { botItemPrRefOfUrl } from '../../../shared/bots/items/bot-items'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId
} from '../../../shared/execution-host/execution-host'
import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/cache/github-cache-key'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { getReadonlyWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
import { isGitHubPRSuppressed } from '../../../shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachment, Worktree } from '../../../shared/worktree/types'
import { HOST_PR_BACKFILL_TTL_MS } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { cachedGitHubPRUrl } from '../../github/pull-requests/refresh/host-pr-cache-read'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from '../../bots/items/bot-item-file-path-containment'

export { normalizePathForContainment } from '../../bots/items/bot-item-file-path-containment'

export type WorktreeReviewView = Pick<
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

type GitHubPrIdentity = { host: string; owner: string; repo: string; number: number }

export function parseGitHubPrUrl(raw: string | undefined): GitHubPrIdentity | null {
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

function attachmentSourceContextRepo(
  attachment: WorkspaceAttachment
): { host: string; owner: string; repo: string } | null {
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
  const { worktree, repo, prCache } = args
  const cachedEntry = readCachedReviewPREntry(worktree, repo, prCache)
  const cachedPr = cachedEntry?.pr ?? null
  if (cachedPr && cachedPr.state !== 'merged' && cachedPr.state !== 'closed') {
    return true
  }
  // A merged PR cannot reopen; a closed PR can reopen remotely and must be freshly verified within TTL.
  let closedFresh = false
  if (cachedEntry && cachedPr?.state === 'closed') {
    closedFresh = isCachedClosedPRFresh(
      cachedEntry,
      repo,
      worktree.branch,
      args.now,
      args.readPrVerifiedAt
    )
    if (!closedFresh) {
      return true
    }
  }
  const verifiedPr =
    cachedPr && (cachedPr.state === 'merged' || (cachedPr.state === 'closed' && closedFresh))
      ? cachedPr
      : null
  const verifiedPrUrl = parseGitHubPrUrl(verifiedPr?.url)

  if (
    typeof worktree.linkedPR === 'number' &&
    worktree.linkedPR > 0 &&
    !isGitHubPRSuppressed(worktree, worktree.linkedPR) &&
    verifiedPr?.number !== worktree.linkedPR
  ) {
    return true
  }

  const reviewAttachments = getReadonlyWorkspaceAttachments(worktree).filter(
    (item) => item.type === 'pr' || item.type === 'mr'
  )
  for (const attachment of reviewAttachments) {
    if (attachment.provider !== 'github') {
      return true
    }
    if (
      isGitHubPRSuppressed(worktree, attachment.number) &&
      !attachment.repoId &&
      !attachment.url &&
      !attachment.taskSourceContext
    ) {
      continue
    }
    if (!verifiedPr || attachment.number !== verifiedPr.number) {
      return true
    }
    if (attachment.repoId !== undefined && attachment.repoId !== repo.id) {
      return true
    }
    if (attachment.taskSourceContext?.repoId && attachment.taskSourceContext.repoId !== repo.id) {
      return true
    }
    if (
      attachment.taskSourceContext?.hostId &&
      attachment.taskSourceContext.hostId !== getRepoExecutionHostId(repo)
    ) {
      return true
    }
    const sourceRepo = attachmentSourceContextRepo(attachment)
    if (
      sourceRepo &&
      (!verifiedPrUrl ||
        sourceRepo.host !== verifiedPrUrl.host ||
        sourceRepo.owner !== verifiedPrUrl.owner ||
        sourceRepo.repo !== verifiedPrUrl.repo)
    ) {
      return true
    }
    if (attachment.url !== undefined) {
      const attachmentUrl = parseGitHubPrUrl(attachment.url)
      if (
        !attachmentUrl ||
        !verifiedPrUrl ||
        attachmentUrl.host !== verifiedPrUrl.host ||
        attachmentUrl.owner !== verifiedPrUrl.owner ||
        attachmentUrl.repo !== verifiedPrUrl.repo ||
        attachmentUrl.number !== verifiedPrUrl.number
      ) {
        return true
      }
    }
  }
  return false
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
