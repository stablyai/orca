import { orderLinearStatusSections } from '../../../../src/shared/linear/status-section-order'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../src/shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../src/shared/github/repositories/repository-identity-key'
import {
  getLinearPriorityLabel,
  getLinearPriorityRank
} from '../hosted-review/mobile-tasks-hosted-review'
import { formatUpdatedAt, taskTime } from './mobile-tasks-item-mapping'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobilePalette } from '../../theme/mobile-theme'
import type { LinearIssueSection } from '../task-list/mobile-tasks-options'
import type {
  LinearDisplayProperty,
  LinearGroupBy,
  LinearOrderBy
} from '../mobile-tasks-view-state-types'
import type {
  GitHubAssignableUser,
  GitHubPRReviewSummary,
  GitHubRepoSources,
  LinearTeam
} from '../mobile-tasks-provider-detail-types'
import type { LinearMobileIssue as LinearIssue } from '../providers/linear/linear-mobile-issue-read'

export function mergeGitHubAssignableUsers(
  users: GitHubAssignableUser[],
  seeds: GitHubAssignableUser[]
): GitHubAssignableUser[] {
  const byLogin = new Map<string, GitHubAssignableUser>()
  for (const user of [...users, ...seeds]) {
    const login = user.login.trim()
    if (!login || byLogin.has(login.toLowerCase())) {
      continue
    }
    byLogin.set(login.toLowerCase(), { ...user, login })
  }
  return [...byLogin.values()]
}

export function getGitHubReviewerSeedUsers(item: {
  reviewRequests?: GitHubAssignableUser[]
  latestReviews?: GitHubPRReviewSummary[]
  author?: string | null
}): GitHubAssignableUser[] {
  const byLogin = new Map<string, GitHubAssignableUser>()
  const add = (user: GitHubAssignableUser): void => {
    const login = user.login.trim()
    if (!login || byLogin.has(login.toLowerCase())) {
      return
    }
    byLogin.set(login.toLowerCase(), { ...user, login })
  }
  for (const user of item.reviewRequests ?? []) {
    add(user)
  }
  for (const review of item.latestReviews ?? []) {
    add({
      login: review.login,
      name: null,
      avatarUrl: review.avatarUrl ?? null
    })
  }
  if (item.author) {
    add({ login: item.author, name: null, avatarUrl: null })
  }
  return [...byLogin.values()]
}

export function sameGitHubOwnerRepo(
  a: GitHubOwnerRepo | null | undefined,
  b: GitHubOwnerRepo | null | undefined
): boolean {
  return !!a && !!b && githubRepoIdentityKey(a) === githubRepoIdentityKey(b)
}

export function gitHubOriginSource(
  sources: GitHubRepoSources | null | undefined
): GitHubOwnerRepo | null {
  if (!sources) {
    return null
  }
  // Older desktops omitted originCandidate and sent origin in prs.
  return sources.originCandidate !== undefined ? sources.originCandidate : sources.prs
}

export function hasGitHubIssueSourceChoice(sources: GitHubRepoSources | undefined): boolean {
  const origin = gitHubOriginSource(sources)
  return Boolean(
    origin && sources?.upstreamCandidate && !sameGitHubOwnerRepo(origin, sources.upstreamCandidate)
  )
}

export function issueSourceSlug(t: Translate, source: GitHubOwnerRepo | null | undefined): string {
  return source ? `${source.owner}/${source.repo}` : t('common.unknown', 'Unknown')
}

export function sortLinearIssues(
  issues: readonly LinearIssue[],
  orderBy: LinearOrderBy
): LinearIssue[] {
  if (issues.length < 2) {
    return [...issues]
  }
  if (orderBy === 'identifier') {
    const collator = new Intl.Collator(undefined, { numeric: true })
    return [...issues].sort((a, b) => collator.compare(a.identifier, b.identifier))
  }
  const keyed = issues.map((issue) => ({
    issue,
    updatedAt: taskTime(issue.updatedAt),
    priority: orderBy === 'updated' ? 0 : getLinearPriorityRank(issue.priority)
  }))
  keyed.sort((a, b) => a.priority - b.priority || b.updatedAt - a.updatedAt)
  return keyed.map(({ issue }) => issue)
}

export function getLinearIssueGroup(
  issue: LinearIssue,
  groupBy: LinearGroupBy,
  t: Translate,
  colors: MobilePalette
): {
  key: string
  label: string
  color: string
} {
  if (groupBy === 'status') {
    return { key: `status:${issue.state.name}`, label: issue.state.name, color: issue.state.color }
  }
  if (groupBy === 'assignee') {
    return {
      key: `assignee:${issue.assignee?.id ?? issue.assignee?.displayName ?? 'unassigned'}`,
      label: issue.assignee?.displayName ?? t('tasks.reviewerLinear.unassigned', 'Unassigned'),
      color: colors.accentBlue
    }
  }
  if (groupBy === 'priority') {
    return {
      key: `priority:${issue.priority}`,
      label: getLinearPriorityLabel(t, issue.priority),
      color: issue.priority === 1 ? colors.statusRed : colors.accentBlue
    }
  }
  if (groupBy === 'team') {
    return { key: `team:${issue.team.id}`, label: issue.team.name, color: issue.state.color }
  }
  return {
    key: 'all',
    label: t('tasks.reviewerLinear.issues', 'Issues'),
    color: colors.accentBlue
  }
}

export function groupLinearIssues(
  issues: LinearIssue[],
  groupBy: LinearGroupBy,
  orderBy: LinearOrderBy,
  t: Translate,
  colors: MobilePalette
): LinearIssueSection[] {
  return groupOrderedLinearIssues(sortLinearIssues(issues, orderBy), groupBy, t, colors)
}

export function groupSortedLinearIssues(
  issues: readonly LinearIssue[],
  groupBy: LinearGroupBy,
  t: Translate,
  colors: MobilePalette
): LinearIssueSection[] {
  return groupOrderedLinearIssues([...issues], groupBy, t, colors)
}

function groupOrderedLinearIssues(
  sorted: LinearIssue[],
  groupBy: LinearGroupBy,
  t: Translate,
  colors: MobilePalette
): LinearIssueSection[] {
  if (groupBy === 'none') {
    return [
      {
        key: 'all',
        label: t('tasks.reviewerLinear.issues', 'Issues'),
        color: colors.accentBlue,
        issues: sorted
      }
    ]
  }
  const sections = new Map<
    string,
    { key: string; label: string; color: string; issues: LinearIssue[] }
  >()
  for (const issue of sorted) {
    const group = getLinearIssueGroup(issue, groupBy, t, colors)
    const section = sections.get(group.key)
    if (section) {
      section.issues.push(issue)
    } else {
      sections.set(group.key, {
        ...group,
        issues: [issue]
      })
    }
  }
  const groups = [...sections.values()]
  return groupBy === 'status' ? orderLinearStatusSections(groups) : groups
}

export function linearIssueSecondaryParts(
  t: Translate,
  issue: LinearIssue,
  displayProperties: ReadonlySet<LinearDisplayProperty>
): string[] {
  const parts = [issue.identifier]
  if (displayProperties.has('priority')) {
    parts.push(getLinearPriorityLabel(t, issue.priority))
  }
  if (displayProperties.has('assignee') && issue.assignee?.displayName) {
    parts.push(issue.assignee.displayName)
  }
  if (displayProperties.has('team')) {
    parts.push(issue.team.name)
  }
  if (displayProperties.has('labels') && issue.labels.length > 0) {
    parts.push(issue.labels.slice(0, 2).join(', '))
  }
  if (displayProperties.has('updated')) {
    parts.push(formatUpdatedAt(issue.updatedAt, t))
  }
  return parts
}

// Older hosts may publish raw persisted strings; decode them as sticky-all.
export function reconcileTeamSelection(teams: LinearTeam[], saved: unknown): Set<string> {
  if (!Array.isArray(saved)) {
    return new Set(teams.map((team) => team.id))
  }
  const available = new Set(teams.map((team) => team.id))
  const next = new Set(saved.filter((id) => available.has(id)))
  return next.size === 0 ? new Set(teams.map((team) => team.id)) : next
}

export function splitCommaList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function splitReviewerList(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
}
