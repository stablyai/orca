import type {
  PRMergeableState,
  PRReviewDecision
} from '../../../../shared/github/pull-requests/pull-request-types'
import {
  GITHUB_ISSUE_STATE_REASONS,
  type GitHubWorkItem
} from '../../../../shared/github/work-items/work-item-types'
import { summarizeProviderChecks } from '../../../../shared/source-control/checks/provider-check-summary'
// The renderer supplies repoId after IPC; main knows only the repository path.
export type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

export const WORK_ITEM_PR_LIST_JSON_FIELDS =
  'number,title,state,url,labels,createdAt,updatedAt,author,isDraft,headRefName,baseRefName,headRefOid,headRepositoryOwner,reviewRequests'

// Keep first-paint reviewers in list payloads; defer costly checks, review decisions and merge metadata.
export const WORK_ITEM_PR_DETAIL_JSON_FIELDS =
  'number,title,state,url,labels,createdAt,updatedAt,author,isDraft,headRefName,baseRefName,headRefOid,headRepositoryOwner,additions,deletions,changedFiles,reviewDecision,reviewRequests,latestReviews,assignees,mergeable,mergeStateStatus,autoMergeRequest,maintainerCanModify'

export function createdAtFromUnknown(
  item: Record<string, unknown>
): Pick<MainWorkItem, 'createdAt'> {
  const createdAt = item.created_at ?? item.createdAt
  return typeof createdAt === 'string' && createdAt ? { createdAt } : {}
}

/** Preserve API-provided avatars with logins; dotcom login-based URLs do not identify Enterprise avatars. */
export function authorFieldsFromUnknown(
  item: Record<string, unknown>
): Pick<MainWorkItem, 'author' | 'authorAvatarUrl'> {
  const user = userFromUnknown(item.user ?? item.author)
  if (!user) {
    return { author: null }
  }
  return {
    author: user.login,
    ...(user.avatarUrl ? { authorAvatarUrl: user.avatarUrl } : {})
  }
}

export function extractHeadOwnerLogin(item: Record<string, unknown>): string | null {
  // gh CLI `pr list --json headRepositoryOwner` shape: { login }
  if (typeof item.headRepositoryOwner === 'object' && item.headRepositoryOwner !== null) {
    const login = (item.headRepositoryOwner as { login?: unknown }).login
    if (typeof login === 'string' && login.trim()) {
      return login
    }
  }
  // REST API `pull_request` shape: head.repo.owner.login
  if (typeof item.head === 'object' && item.head !== null) {
    const head = item.head as { repo?: unknown; user?: unknown; label?: unknown }
    const repo = head.repo
    if (typeof repo === 'object' && repo !== null) {
      const owner = (repo as { owner?: unknown }).owner
      if (typeof owner === 'object' && owner !== null) {
        const login = (owner as { login?: unknown }).login
        if (typeof login === 'string' && login.trim()) {
          return login
        }
      }
    }
    // Deleted/inaccessible forks may retain head.user/head.label while head.repo is null.
    const user = head.user
    if (typeof user === 'object' && user !== null) {
      const login = (user as { login?: unknown }).login
      if (typeof login === 'string' && login.trim()) {
        return login
      }
    }
    if (typeof head.label === 'string') {
      const owner = head.label.split(':', 1)[0]?.trim()
      if (owner) {
        return owner
      }
    }
  }
  return null
}

export function userFromUnknown(
  value: unknown
): { login: string; name: string | null; avatarUrl: string } | null {
  if (typeof value === 'string') {
    const login = value.trim()
    return login ? { login, name: null, avatarUrl: '' } : null
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const raw = value as Record<string, unknown>
  const login = typeof raw.login === 'string' ? raw.login.trim() : ''
  if (!login) {
    return null
  }
  const databaseId = numberFromUnknown(raw.databaseId)
  return {
    login,
    name: typeof raw.name === 'string' ? raw.name : null,
    avatarUrl:
      typeof raw.avatarUrl === 'string'
        ? raw.avatarUrl
        : typeof raw.avatar_url === 'string'
          ? raw.avatar_url
          : databaseId !== undefined
            ? `https://avatars.githubusercontent.com/u/${databaseId}?v=4`
            : ''
  }
}

export function usersFromUnknown(
  value: unknown
): { login: string; name: string | null; avatarUrl: string }[] {
  if (!Array.isArray(value)) {
    return []
  }
  const users: { login: string; name: string | null; avatarUrl: string }[] = []
  for (const entry of value) {
    const direct = userFromUnknown(entry)
    if (direct) {
      users.push(direct)
      continue
    }
    if (typeof entry === 'object' && entry !== null) {
      const raw = entry as Record<string, unknown>
      const nested = userFromUnknown(raw.requestedReviewer ?? raw.user ?? raw.author)
      if (nested) {
        users.push(nested)
      }
    }
  }
  return users
}

// Why: gh --json lists the reviewer directly; GraphQL nodes nest it under requestedReviewer.
function isTeamReviewRequest(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if ('requestedReviewer' in value) {
    return isTeamReviewRequest(value.requestedReviewer)
  }
  return '__typename' in value && value.__typename === 'Team'
}

// Why: REST lists team reviewers separately in requested_teams.
export function hasTeamReviewRequest(item: Record<string, unknown>): boolean {
  if (Array.isArray(item.requested_teams) && item.requested_teams.length > 0) {
    return true
  }
  return Array.isArray(item.reviewRequests) && item.reviewRequests.some(isTeamReviewRequest)
}

export function latestReviewsFromUnknown(
  value: unknown
): NonNullable<GitHubWorkItem['latestReviews']> {
  if (!Array.isArray(value)) {
    return []
  }
  const reviews: NonNullable<GitHubWorkItem['latestReviews']> = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const raw = entry as Record<string, unknown>
    const author = userFromUnknown(raw.author)
    if (!author) {
      continue
    }
    reviews.push({
      login: author.login,
      state: typeof raw.state === 'string' ? raw.state : null,
      avatarUrl: author.avatarUrl
    })
  }
  return reviews
}

function accountId(user: unknown): number | undefined {
  return typeof user === 'object' && user !== null && 'id' in user
    ? numberFromUnknown(user.id)
    : undefined
}

/** REST lists every review, oldest first, one per line here; a later comment leaves a verdict standing. */
export function latestReviewsFromRest(
  history: string,
  pullRequest: Record<string, unknown>
): NonNullable<GitHubWorkItem['latestReviews']> {
  const reviews = new Map<string, NonNullable<GitHubWorkItem['latestReviews']>[number]>()
  const { user: opener, requested_reviewers: asked } = pullRequest
  // As in GitHub's list: neither the author nor anyone asked again, by id as an app can have two names.
  const unlisted = new Set([opener, ...(Array.isArray(asked) ? asked : [])].map(accountId))
  for (const line of history.split('\n').filter(Boolean)) {
    const { user, state }: Record<string, unknown> = JSON.parse(line)
    const author = userFromUnknown(user)
    // REST ends an app's login with [bot]; gh does not.
    const login = author?.login.replace(/\[bot\]$/, '')
    if (
      !login ||
      typeof state !== 'string' ||
      state === 'PENDING' ||
      unlisted.has(accountId(user))
    ) {
      continue
    }
    if (state !== 'COMMENTED' || !reviews.has(login)) {
      reviews.set(login, { login, state, avatarUrl: author?.avatarUrl })
    }
  }
  return [...reviews.values()]
}

export function numberFromUnknown(value: unknown): number | undefined {
  // Preserve null as unknown: Number(null) would invent a zero count or user ID.
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value !== 'string' || !value.trim()) {
    return undefined
  }
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

export function normalizePRMergeable(value: unknown): PRMergeableState | undefined {
  const raw = typeof value === 'string' ? value.toUpperCase() : ''
  if (raw === 'MERGEABLE' || raw === 'CONFLICTING' || raw === 'UNKNOWN') {
    return raw
  }
  if (typeof value === 'boolean') {
    return value ? 'MERGEABLE' : 'CONFLICTING'
  }
  return undefined
}

export function issueStateReasonFieldFromUnknown(
  value: unknown
): Pick<MainWorkItem, 'stateReason'> {
  if (value === null) {
    return { stateReason: null }
  }
  if (typeof value !== 'string') {
    return {}
  }
  const normalized = value.toLowerCase()
  const stateReason = GITHUB_ISSUE_STATE_REASONS.find((reason) => reason === normalized)
  return stateReason ? { stateReason } : {}
}

export function normalizeReviewDecision(value: unknown): PRReviewDecision | null {
  return value === 'APPROVED' || value === 'CHANGES_REQUESTED' || value === 'REVIEW_REQUIRED'
    ? value
    : null
}

export function isAutoMergeEnabled(value: unknown): boolean {
  return typeof value === 'object' && value !== null
}

export function checkRollupEntries(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value
  }
  if (typeof value !== 'object' || value === null) {
    return []
  }
  const raw = value as Record<string, unknown>
  const nodes = (raw.contexts as { nodes?: unknown } | undefined)?.nodes
  return Array.isArray(nodes) ? nodes : []
}

export function deriveWorkItemCheckSummary(value: unknown): GitHubWorkItem['checksSummary'] {
  return summarizeProviderChecks(
    checkRollupEntries(value).map((entry) => {
      if (typeof entry !== 'object' || entry === null) {
        return { status: '', conclusion: '' }
      }
      const raw = entry as Record<string, unknown>
      // StatusContext supplies state without CheckRun's status/conclusion.
      return {
        status: String(raw.status ?? ''),
        conclusion: String(raw.conclusion ?? raw.state ?? '')
      }
    })
  )
}
