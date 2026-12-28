import type { CheckStatus } from '#shared/github/pull-requests/pull-request-types'
import {
  GITEA_MERGE_METHODS,
  type GiteaMergeMethod,
  type GiteaPrFileStatus,
  type GiteaPrLabel,
  type GiteaPrMergeSettings,
  type GiteaPrRepo,
  type GiteaPrReviewSummary,
  type GiteaPrSummary
} from '#shared/source-control/gitea/gitea-pr-types'
import {
  mapGiteaMergeable,
  mapGiteaPullRequestState,
  type RawGiteaPullRequest as RawGiteaPullRequestBase
} from './pull-request-mappers'
import type { GiteaRepoRef } from './repository-ref'

export type RawGiteaUser = {
  login?: string | null
  full_name?: string | null
  avatar_url?: string | null
}

export type RawGiteaLabel = {
  name?: string | null
  color?: string | null
  description?: string | null
}

/** The pull request object as the single-PR and list endpoints return it, beyond the fields the card reads. */
export type RawGiteaPullRequest = RawGiteaPullRequestBase & {
  body?: string | null
  created_at?: string | null
  merged_at?: string | null
  merged_by?: RawGiteaUser | null
  merge_commit_sha?: string | null
  merge_base?: string | null
  additions?: number | null
  deletions?: number | null
  changed_files?: number | null
  labels?: RawGiteaLabel[] | null
  user?: RawGiteaUser | null
  requested_reviewers?: RawGiteaUser[] | null
  comments?: number | null
  review_comments?: number | null
  base?: {
    ref?: string | null
    sha?: string | null
    repo?: { full_name?: string | null } | null
  } | null
}

export type RawGiteaReview = {
  id?: number
  state?: string | null
  official?: boolean | null
  dismissed?: boolean | null
  stale?: boolean | null
  user?: RawGiteaUser | null
  submitted_at?: string | null
}

export type RawGiteaRepository = {
  allow_merge_commits?: boolean | null
  allow_squash_merge?: boolean | null
  allow_rebase?: boolean | null
  allow_rebase_explicit?: boolean | null
  allow_fast_forward_only_merge?: boolean | null
  default_merge_style?: string | null
}

export function giteaPrRepo(repo: GiteaRepoRef): GiteaPrRepo {
  return { host: repo.host, owner: repo.owner, repo: repo.repo }
}

export function trimmedGiteaText(value: string | null | undefined): string | null {
  const next = value?.trim() ?? ''
  return next.length > 0 ? next : null
}

/** Preserves leading/trailing spaces in git filenames while rejecting empty or non-string values. */
export function nonEmptyGiteaPath(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function mapGiteaLabels(raw: RawGiteaLabel[] | null | undefined): GiteaPrLabel[] {
  return (raw ?? []).flatMap((label) => {
    const name = trimmedGiteaText(label.name)
    if (!name) {
      return []
    }
    // Gitea sends a bare hex color; a leading # would double once the phone prefixes it.
    const color = (label.color ?? '').replace(/^#/, '').toLowerCase()
    const description = trimmedGiteaText(label.description)
    return [
      {
        name,
        color: /^[0-9a-f]{3}([0-9a-f]{3})?$/.test(color) ? color : '6b7280',
        ...(description ? { description } : {})
      }
    ]
  })
}

function headLabel(raw: RawGiteaPullRequest, repo: GiteaRepoRef): string | null {
  const baseFullName =
    trimmedGiteaText(raw.base?.repo?.full_name)?.toLowerCase() ??
    `${repo.owner}/${repo.repo}`.toLowerCase()
  const headFullName = trimmedGiteaText(raw.head?.repo?.full_name)?.toLowerCase()
  if (headFullName && headFullName === baseFullName) {
    return null
  }
  const headRef = raw.head?.ref ?? ''
  const label = trimmedGiteaText(raw.head?.label)
  if (label) {
    const colonIndex = label.indexOf(':')
    const baseOwner = baseFullName.split('/')[0] ?? ''
    if (
      !headFullName &&
      colonIndex > 0 &&
      label.slice(0, colonIndex).toLowerCase() === baseOwner &&
      label.slice(colonIndex + 1) === headRef
    ) {
      return null
    }
    return label
  }
  const rawHeadRepo = trimmedGiteaText(raw.head?.repo?.full_name)
  return rawHeadRepo && headRef ? `${rawHeadRepo.split('/')[0] ?? ''}:${headRef}` : null
}

/** List rows carry no status: the combined status costs one request per PR, so only details read it. */
export function mapGiteaPrSummary(
  raw: RawGiteaPullRequest,
  repo: GiteaRepoRef,
  status: CheckStatus = 'neutral'
): GiteaPrSummary | null {
  if (typeof raw.number !== 'number' || !raw.title || !raw.html_url) {
    return null
  }
  return {
    number: raw.number,
    title: raw.title,
    state: mapGiteaPullRequestState(raw),
    url: raw.html_url,
    author: trimmedGiteaText(raw.user?.login) ?? trimmedGiteaText(raw.user?.full_name),
    authorAvatarUrl: trimmedGiteaText(raw.user?.avatar_url),
    headRef: raw.head?.ref ?? '',
    headLabel: headLabel(raw, repo),
    baseRef: raw.base?.ref ?? '',
    headSha: trimmedGiteaText(raw.head?.sha),
    createdAt: raw.created_at ?? '',
    updatedAt: raw.updated_at ?? '',
    mergedAt: raw.merged_at ?? null,
    draft: raw.draft === true,
    mergeable: mapGiteaMergeable(raw),
    labels: mapGiteaLabels(raw.labels),
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    changedFiles: raw.changed_files ?? 0,
    status,
    repo: giteaPrRepo(repo)
  }
}

/** The latest official review per reviewer decides; dismissed and stale ones do not count. */
export function mapGiteaReviewSummary(
  reviews: readonly RawGiteaReview[],
  requestedReviewers: readonly string[],
  incomplete = false
): GiteaPrReviewSummary {
  const latestByReviewer = new Map<string, RawGiteaReview>()
  let commentCount = 0
  const ordered = [...reviews].sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
  for (const review of ordered) {
    const reviewer = trimmedGiteaText(review.user?.login)
    const state = review.state?.toUpperCase()
    if (!reviewer || review.official === false || review.dismissed === true) {
      continue
    }
    if (state === 'COMMENT') {
      commentCount += 1
      continue
    }
    if (state === 'APPROVED' || state === 'REQUEST_CHANGES') {
      latestByReviewer.set(reviewer.toLowerCase(), review)
    }
  }
  const approvedBy: string[] = []
  const changesRequestedBy: string[] = []
  const activeReviewers = new Set<string>()
  for (const review of latestByReviewer.values()) {
    const login = trimmedGiteaText(review.user?.login) ?? ''
    if (review.state?.toUpperCase() === 'REQUEST_CHANGES') {
      changesRequestedBy.push(login)
      activeReviewers.add(login.toLowerCase())
    } else if (review.stale !== true) {
      // An approval of an older head no longer vouches for the current one.
      approvedBy.push(login)
      activeReviewers.add(login.toLowerCase())
    }
  }
  const requested = requestedReviewers.filter((login) => !activeReviewers.has(login.toLowerCase()))
  const decision: GiteaPrReviewSummary['decision'] = incomplete
    ? null
    : changesRequestedBy.length > 0
      ? 'changes_requested'
      : approvedBy.length > 0
        ? 'approved'
        : requested.length > 0
          ? 'review_required'
          : null
  return {
    approvedBy,
    changesRequestedBy,
    commentCount,
    requestedReviewers: requested,
    decision,
    ...(incomplete ? { incomplete: true } : {})
  }
}

const MERGE_FLAGS: Readonly<Record<GiteaMergeMethod, keyof RawGiteaRepository>> = {
  merge: 'allow_merge_commits',
  squash: 'allow_squash_merge',
  rebase: 'allow_rebase',
  'rebase-merge': 'allow_rebase_explicit',
  'fast-forward-only': 'allow_fast_forward_only_merge'
}

/** A missing repository answer allows every method, as a server that never said otherwise would. */
export function mapGiteaMergeSettings(
  repository: RawGiteaRepository | null | undefined
): GiteaPrMergeSettings {
  const allowed = GITEA_MERGE_METHODS.filter(
    (method) => repository?.[MERGE_FLAGS[method]] !== false
  )
  // The server names a style in a free string; only one it allows is taken as the default.
  const configured = GITEA_MERGE_METHODS.find(
    (method) => method === repository?.default_merge_style
  )
  return {
    allowed,
    default: configured && allowed.includes(configured) ? configured : (allowed[0] ?? 'merge')
  }
}

const GITEA_FILE_STATUS: Record<string, GiteaPrFileStatus> = {
  deleted: 'removed',
  typechange: 'changed',
  added: 'added',
  modified: 'modified',
  renamed: 'renamed',
  copied: 'copied',
  changed: 'changed',
  unchanged: 'unchanged'
}

/** Gitea's own status names; an empty or unknown one reads as a plain modification. */
export function mapGiteaFileStatus(status: string | null | undefined): GiteaPrFileStatus {
  return GITEA_FILE_STATUS[(status ?? '').toLowerCase()] ?? 'modified'
}
