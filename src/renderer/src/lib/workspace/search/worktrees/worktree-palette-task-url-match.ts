import { foldComparableGitHubHost } from '../../../../../../shared/git/remotes/git-remote-host-alias'
import {
  matchGitRemoteKeyParts,
  splitGitRemoteKey,
  type GitRemoteKeyParts
} from '../../../../../../shared/git/remotes/git-remote-identity'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  isSchemelessGitHubUrl,
  parseGitHubIssueOrPRLink,
  parseSavedGitHubItemLink,
  type GitHubIssueOrPRLink,
  type RepoSlug
} from '../../../../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'
import { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import {
  parseJiraIssueUrl,
  type ParsedJiraIssueUrl
} from '../../../../../../shared/jira/jira-issue-url'
import {
  parseLinearIssueUrlIntent,
  type LinearIssueUrlIntent
} from '../../../../../../shared/linear/links'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { normalizeLinearIdentifier } from '../../../work-items/linear/linear-issue-workspace-attachment'
import {
  worktreeMatchesGitLabUrl,
  type GitLabIssueOrMRLink
} from './worktree-palette-gitlab-url-match'
import { isWorktreePaletteQueryTooLarge } from '../../../../../../shared/palette-match/worktree-palette-query-bounds'
import { buildWorktreePaletteTaskUrlResult } from './worktree-palette-task-url-result'
import type { PaletteSearchResult } from './worktree-palette-search'
import { getPaletteWorktreeExecutionHostId } from '../palette-repo-resolution'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type CmdJTaskSourceUrl =
  | { provider: 'github'; link: GitHubIssueOrPRLink }
  | { provider: 'linear'; intent: LinearIssueUrlIntent }
  | { provider: 'gitlab'; link: GitLabIssueOrMRLink }
  | { provider: 'jira'; parsed: ParsedJiraIssueUrl }

export type CmdJTaskUrlCreatePreview = {
  provider: 'github' | 'gitlab' | 'jira'
  identifier: string
  subtitle: string
  createLabel: string
  kindLabel: string
  loading?: boolean
}

export function withResolvedCmdJGitHubPreview(
  preview: CmdJTaskUrlCreatePreview,
  resolvedTitle: string | null,
  loading: boolean
): CmdJTaskUrlCreatePreview {
  if (preview.provider !== 'github') {
    return preview
  }
  if (resolvedTitle) {
    return {
      ...preview,
      subtitle: resolvedTitle,
      createLabel: `${preview.createLabel}: ${resolvedTitle}`,
      loading: false
    }
  }
  return loading ? { ...preview, loading: true } : preview
}

function githubIdentityKey(slug: RepoSlug): string {
  return githubRepoIdentityKey({
    owner: slug.owner,
    repo: slug.repo,
    host: slug.host?.replace(/^www\./i, '')
  })
}

function githubLinksEqual(left: GitHubIssueOrPRLink, right: GitHubIssueOrPRLink): boolean {
  return (
    left.type === right.type &&
    left.number === right.number &&
    githubIdentityKey(left.slug) === githubIdentityKey(right.slug)
  )
}

function parseOwnerRepoDisplayName(value: string | null | undefined): RepoSlug | null {
  const match = /^([^/]+)\/([^/]+)$/.exec(value?.trim() ?? '')
  if (!match) {
    return null
  }
  return { owner: match[1], repo: match[2] }
}

/** Host + `owner/repo` tail, matching how `GitRemoteIdentity.canonicalKey` is built. */
function githubRemoteKeyParts(slug: RepoSlug): GitRemoteKeyParts {
  return {
    host: foldComparableGitHubHost((slug.host || 'github.com').replace(/:\d+$/, '')),
    tail: `${slug.owner.toLowerCase()}/${slug.repo.replace(/\.git$/i, '').toLowerCase()}`
  }
}

function remoteIdentityMatchesGitHubSlug(repo: Repo, slug: RepoSlug): boolean | 'unknown' {
  const identity = repo.gitRemoteIdentity
  const identityParts = splitGitRemoteKey(identity?.canonicalKey, foldComparableGitHubHost)
  if (!identityParts) {
    return 'unknown'
  }
  const verdict = matchGitRemoteKeyParts(identityParts, githubRemoteKeyParts(slug))
  if (verdict !== false) {
    return verdict
  }
  // Single-remote identity can hide a fork’s origin behind upstream; remain permissive for fork URLs. GitLab makes the opposite trade (STA-4450); alignment needs a separate change.
  return identity?.remoteName === 'upstream' ? 'unknown' : false
}

/** Tri-state: `'unknown'` stays permissive for forks and host aliases. */
function repoMatchesGitHubSlug(repo: Repo | undefined, slug: RepoSlug): boolean | 'unknown' {
  if (!repo) {
    return 'unknown'
  }
  // Host-agnostic displayName preserves mirror/alias matching; probed remote fills only missing name evidence.
  const fromName = parseOwnerRepoDisplayName(repo.displayName)
  if (fromName) {
    return githubIdentityKey({ ...fromName, host: slug.host }) === githubIdentityKey(slug)
  }
  if (repo.upstream?.owner && repo.upstream.repo) {
    return githubIdentityKey(repo.upstream) === githubIdentityKey(slug)
  }
  // Basename-only names are common; repo-scoped bare numbers still need the actual remote gate.
  return remoteIdentityMatchesGitHubSlug(repo, slug)
}

export function parseCmdJTaskSourceUrl(query: string): CmdJTaskSourceUrl | null {
  const trimmed = query.trim()
  if (isWorktreePaletteQueryTooLarge(trimmed)) {
    return null
  }
  // Only GitHub links may omit the scheme. Skip four URL constructor exceptions for plain searches.
  if (!trimmed.includes(':') && !isSchemelessGitHubUrl(trimmed)) {
    return null
  }

  const linear = parseLinearIssueUrlIntent(trimmed)
  if (linear) {
    return { provider: 'linear', intent: linear }
  }

  const github = parseGitHubIssueOrPRLink(trimmed)
  if (github) {
    return { provider: 'github', link: github }
  }

  const gitlab = parseGitLabIssueOrMRLink(trimmed)
  if (gitlab) {
    return { provider: 'gitlab', link: gitlab }
  }

  const jira = parseJiraIssueUrl(trimmed)
  if (jira) {
    return { provider: 'jira', parsed: jira }
  }

  return null
}

/** Forge links without a create action can still find the worktrees they are attached to. */
export function parseCmdJSavedItemLink(query: string): GitHubIssueOrPRLink | null {
  return isWorktreePaletteQueryTooLarge(query) || !query.includes(':')
    ? null
    : parseSavedGitHubItemLink(query)
}

export function getCmdJTaskUrlCreatePreview(
  intent: CmdJTaskSourceUrl,
  t: Translate = translate
): CmdJTaskUrlCreatePreview | null {
  if (intent.provider === 'linear') {
    return null
  }
  if (intent.provider === 'github') {
    const { slug, number, type } = intent.link
    const repo = `${slug.owner}/${slug.repo}`
    const kindLabel =
      type === 'pr'
        ? t('worktreeJumpPalette.taskUrl.githubPr', 'GitHub pull request')
        : t('workspace.links.kind.github_issue', 'GitHub issue')
    const createLabel = t(
      'worktreeJumpPalette.taskUrl.createGithub',
      'Create worktree from {{kindLabel}} {{repo}}#{{number}}',
      { kindLabel, repo, number }
    )
    return { provider: 'github', identifier: `#${number}`, subtitle: repo, kindLabel, createLabel }
  }
  if (intent.provider === 'gitlab') {
    const { slug, number, type } = intent.link
    const project = `${slug.host}/${slug.path}`
    const kindLabel =
      type === 'mr'
        ? t('worktreeJumpPalette.taskUrl.gitlabMr', 'GitLab merge request')
        : t('workspace.links.kind.gitlab_issue', 'GitLab issue')
    const identifier = type === 'mr' ? `!${number}` : `#${number}`
    const createLabel = t(
      'worktreeJumpPalette.taskUrl.createGitlab',
      'Create worktree from {{kindLabel}} {{project}}{{identifier}}',
      { kindLabel, project, identifier }
    )
    return { provider: 'gitlab', identifier, subtitle: project, kindLabel, createLabel }
  }
  const { issueKey, origin } = intent.parsed
  return {
    provider: 'jira',
    identifier: issueKey,
    subtitle: origin.replace(/^https?:\/\//, ''),
    kindLabel: t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.jiraIssue', 'Jira issue'),
    createLabel: t(
      'worktreeJumpPalette.taskUrl.createJira',
      'Create worktree from Jira issue {{issueKey}}',
      { issueKey }
    )
  }
}

function worktreeMatchesGitHubUrl(
  worktree: Worktree,
  link: GitHubIssueOrPRLink,
  repo: Repo | undefined,
  review: HostedReviewInfo | null | undefined
): boolean {
  const attachments = getWorkspaceAttachments(worktree).filter((item) => item.provider === 'github')
  const attachmentMatch = attachments.some((item) => {
    const itemUrl = item.url ? parseSavedGitHubItemLink(item.url) : null
    if (itemUrl) {
      return githubLinksEqual(itemUrl, link)
    }
    return (
      item.type === link.type &&
      item.number === link.number &&
      repoMatchesGitHubSlug(repo, link.slug) !== false
    )
  })
  const reviewUrl = review?.url ? parseGitHubIssueOrPRLink(review.url) : null
  const legacyItem = worktree.linkedWorkItem
  const legacyNumberMatch =
    !legacyItem?.url &&
    legacyItem?.provider === 'github' &&
    legacyItem.type === link.type &&
    legacyItem.number === link.number &&
    repoMatchesGitHubSlug(repo, link.slug) !== false
  return (
    attachmentMatch || legacyNumberMatch || Boolean(reviewUrl && githubLinksEqual(reviewUrl, link))
  )
}

function worktreeMatchesLinearUrl(worktree: Worktree, intent: LinearIssueUrlIntent): boolean {
  const identifier = normalizeLinearIdentifier(intent.identifier)
  return getWorkspaceAttachments(worktree).some((item) => {
    if (item.provider !== 'linear') {
      return false
    }
    const linkedUrl = item.url ? parseLinearIssueUrlIntent(item.url) : null
    const linkedIdentifier = normalizeLinearIdentifier(
      item.identifier ?? item.linearIdentifier ?? linkedUrl?.identifier
    )
    if (!identifier || linkedIdentifier !== identifier) {
      return false
    }
    const org = (item.linearOrganizationUrlKey ?? linkedUrl?.organizationUrlKey)
      ?.trim()
      .toLowerCase()
    return !org || org === intent.organizationUrlKey.toLowerCase()
  })
}

function worktreeMatchesJiraUrl(worktree: Worktree, parsed: ParsedJiraIssueUrl): boolean {
  return getWorkspaceAttachments(worktree).some((item) => {
    if (item.provider !== 'jira') {
      return false
    }
    const linkedUrl = item.url ? parseJiraIssueUrl(item.url) : null
    if (linkedUrl) {
      return (
        linkedUrl.issueKey === parsed.issueKey &&
        linkedUrl.origin === parsed.origin &&
        linkedUrl.sitePath === parsed.sitePath
      )
    }
    return (item.identifier ?? item.jiraIdentifier)?.toUpperCase() === parsed.issueKey
  })
}

function buildGitHubItemLinkResult(
  worktree: Worktree,
  { type, number }: GitHubIssueOrPRLink
): PaletteSearchResult {
  const worktreeHostId = getPaletteWorktreeExecutionHostId(worktree)
  return buildWorktreePaletteTaskUrlResult({
    worktreeId: worktree.id,
    ...(worktreeHostId ? { worktreeHostId } : {}),
    labelKind: type,
    text: `${type === 'pr' ? 'PR' : 'Issue'} #${number}`
  })
}

export function matchWorktreePaletteSavedItemLink(
  worktree: Worktree,
  link: GitHubIssueOrPRLink
): PaletteSearchResult | null {
  const isAttached = getWorkspaceAttachments(worktree).some((item) => {
    const itemLink = item.url ? parseSavedGitHubItemLink(item.url) : null
    return itemLink !== null && githubLinksEqual(itemLink, link)
  })
  return isAttached ? buildGitHubItemLinkResult(worktree, link) : null
}

export function matchWorktreePaletteTaskUrl(args: {
  worktree: Worktree
  intent: CmdJTaskSourceUrl
  repo?: Repo
  review?: HostedReviewInfo | null
}): PaletteSearchResult | null {
  const { worktree, intent, repo, review } = args
  const worktreeHostId = getPaletteWorktreeExecutionHostId(worktree)
  const buildResult = (labelKind: 'mr' | 'issue', text: string): PaletteSearchResult =>
    buildWorktreePaletteTaskUrlResult({
      worktreeId: worktree.id,
      ...(worktreeHostId ? { worktreeHostId } : {}),
      labelKind,
      text
    })
  if (intent.provider === 'github') {
    return worktreeMatchesGitHubUrl(worktree, intent.link, repo, review)
      ? buildGitHubItemLinkResult(worktree, intent.link)
      : null
  }
  if (intent.provider === 'linear') {
    return worktreeMatchesLinearUrl(worktree, intent.intent)
      ? buildResult('issue', intent.intent.identifier)
      : null
  }
  if (intent.provider === 'gitlab') {
    return worktreeMatchesGitLabUrl(worktree, intent.link, repo, review)
      ? buildResult(
          intent.link.type === 'mr' ? 'mr' : 'issue',
          `${intent.link.type === 'mr' ? 'MR' : 'Issue'} #${intent.link.number}`
        )
      : null
  }
  return worktreeMatchesJiraUrl(worktree, intent.parsed)
    ? buildResult('issue', intent.parsed.issueKey)
    : null
}
