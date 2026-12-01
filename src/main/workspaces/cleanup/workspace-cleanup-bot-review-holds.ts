// Cross-repo review attachment holds and cross-platform file-link path containment for bot cleanup.
import { posix as posixPath } from 'node:path'
import { botItemPrRefOfUrl } from '../../../shared/bots/bot-items'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { getReadonlyWorkspaceAttachments } from '../../../shared/workspace-attachments/workspace-attachments'
import { isGitHubPRSuppressed } from '../../../shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachment, Worktree } from '../../../shared/worktree/types'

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

/**
 * Fail-closed check for open, draft, uncached, non-GitHub, or cross-repo review holds.
 * A secondary review attachment is considered settled ONLY when every present identity field
 * (`provider`, `number`, `repoId`, `taskSourceContext`, `url`) proves it is the exact same
 * verified merged/closed GitHub PR as the branch's cached PR.
 */
export function hasOpenOrUnverifiedReviewHold(args: {
  worktree: WorktreeReviewView
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>
  prCache: PRCacheView<PRInfo>
}): boolean {
  const { worktree, repo, prCache } = args
  const cachedPr = readWorkspaceReviewPR(worktree, repo, prCache)
  if (cachedPr && cachedPr.state !== 'merged' && cachedPr.state !== 'closed') {
    return true
  }
  const verifiedPr =
    cachedPr && (cachedPr.state === 'merged' || cachedPr.state === 'closed') ? cachedPr : null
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

const WSL_UNC_PREFIX_RE = /^\/\/wsl(?:\$|\.localhost)\/([^/]+)(\/.*)?$/i

/** Normalizes a filesystem path for cross-platform containment checks (POSIX, macOS, Windows, UNC/WSL). */
export function normalizePathForContainment(
  rawPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const unified = rawPath.trim().replaceAll('\\', '/')
  if (!unified) {
    return ''
  }
  const wslMatch = WSL_UNC_PREFIX_RE.exec(unified)
  if (wslMatch) {
    const distro = wslMatch[1]!.toLowerCase()
    const sub = posixPath.normalize(wslMatch[2] || '/').replace(/\/$/, '')
    return `//wsl/${distro}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const uncMatch = /^(\/\/[^/]+\/[^/]+)(\/.*)?$/.exec(unified)
  if (uncMatch) {
    const share = uncMatch[1]!
    const sub = posixPath.normalize(uncMatch[2] || '/').replace(/\/$/, '')
    return `${share}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const driveMatch = /^([a-zA-Z]:)(\/.*)?$/.exec(unified)
  if (driveMatch) {
    const drive = driveMatch[1]!.toLowerCase()
    const sub = posixPath.normalize(driveMatch[2] || '/').replace(/\/$/, '')
    return `${drive}${sub === '/' ? '' : sub}`.toLowerCase()
  }
  const normalized = posixPath.normalize(unified).replace(/\/$/, '')
  return platform === 'darwin' ? normalized.toLowerCase() : normalized
}

/** O(worktrees + fileLinks × pathDepth) containment index: which worktrees contain an active bot-item file link. */
export function buildHeldFileWorktreeIds(
  worktrees: readonly { worktreeId: string; path: string }[],
  filePaths: readonly string[]
): ReadonlySet<string> {
  if (worktrees.length === 0 || filePaths.length === 0) {
    return new Set()
  }
  const byNormalizedPath = new Map<string, string[]>()
  for (const wt of worktrees) {
    const key = normalizePathForContainment(wt.path)
    if (!key) {
      continue
    }
    const ids = byNormalizedPath.get(key)
    if (ids) {
      ids.push(wt.worktreeId)
    } else {
      byNormalizedPath.set(key, [wt.worktreeId])
    }
  }
  const held = new Set<string>()
  for (const rawFile of filePaths) {
    let current = normalizePathForContainment(rawFile)
    if (!current) {
      continue
    }
    for (let depth = 0; depth < 64 && current.length > 0; depth++) {
      const matched = byNormalizedPath.get(current)
      if (matched) {
        for (const id of matched) {
          held.add(id)
        }
      }
      const slash = current.lastIndexOf('/')
      if (slash <= 0) {
        break
      }
      current = current.slice(0, slash)
    }
  }
  return held
}
