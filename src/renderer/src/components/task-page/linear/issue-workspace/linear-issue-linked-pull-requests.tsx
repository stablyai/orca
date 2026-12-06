import React, { createElement } from 'react'
import { ArrowRight, ExternalLink, GitPullRequest } from 'lucide-react'

import { getReviewStateIcon } from '@/components/github/review-state-presentation'
import { useNativeChatHoverPreview } from '@/components/native-chat/links/previews/use-native-chat-hover-preview'
import { TaskPageGitHubWorkItemStateBadge } from '@/components/task-page/github/listing/task-page-github-work-item-status-badge'
import { PRChecksCell } from '@/components/task-page/github/pull-requests/ChecksCell'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { useRepoSlugIndex } from '@/lib/workspace/catalog/repo-slug-index'
import {
  parseGitHubIssueOrPRLink,
  type GitHubIssueOrPRLink
} from '../../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type {
  LinearIssue,
  LinearIssueLinkedPullRequest
} from '../../../../../../shared/linear/issue-types'
import { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  linkedPullRequestReadKey,
  loadLinkedPullRequest,
  openLinkedPullRequestInOrca,
  readCachedLinkedPullRequest
} from './linear-issue-linked-pull-request-reads'

const noop = (): void => {}

// GitHub numbers pull requests with #, GitLab merge requests with !.
function getLinkedPullRequestReference(url: string): string | null {
  const github = parseGitHubIssueOrPRLink(url)
  if (github) {
    return `#${github.number}`
  }
  const gitlab = parseGitLabIssueOrMRLink(url)
  return gitlab ? `!${gitlab.number}` : null
}

// Why: stretched over the row, so a click anywhere but the checks pill opens the pull request.
const ROW_CONTROL_CLASS_NAME =
  'min-w-0 flex-1 truncate text-left outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-1 focus-visible:after:ring-ring'

export function LinearIssueLinkedPullRequestRow({
  pullRequest,
  item,
  onOpenInOrca,
  onOpenChecks = noop
}: {
  pullRequest: LinearIssueLinkedPullRequest
  /** GitHub's answer for a repo Orca knows; null shows what Linear recorded. */
  item: GitHubWorkItem | null
  /** Set when the repo is an Orca project; otherwise the row is a link to the pull request. */
  onOpenInOrca?: () => void
  onOpenChecks?: () => void
}): React.JSX.Element {
  const reference = getLinkedPullRequestReference(pullRequest.url)
  const showChecks = item?.checksSummary && (item.state === 'open' || item.state === 'draft')
  const title = item?.title || pullRequest.title
  return (
    <div className="relative flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground">
      {createElement((item && getReviewStateIcon(item.state)) ?? GitPullRequest, {
        className: 'size-3.5 shrink-0',
        'aria-hidden': true
      })}
      {reference ? <span className="shrink-0 font-mono text-xs">{reference}</span> : null}
      {onOpenInOrca ? (
        <button
          type="button"
          onClick={onOpenInOrca}
          title={pullRequest.url}
          className={ROW_CONTROL_CLASS_NAME}
        >
          {title}
        </button>
      ) : (
        <a
          href={pullRequest.url}
          onClick={openAppHttpLinkFromAnchor}
          title={pullRequest.url}
          className={ROW_CONTROL_CLASS_NAME}
        >
          {title}
        </a>
      )}
      {item ? (
        <TaskPageGitHubWorkItemStateBadge item={item} className="shrink-0" />
      ) : pullRequest.subtitle ? (
        <span className="max-w-[30%] shrink-0 truncate text-xs">{pullRequest.subtitle}</span>
      ) : null}
      {showChecks ? (
        <span className="relative flex shrink-0">
          <PRChecksCell item={item} onOpen={onOpenChecks} onLoadChecks={noop} />
        </span>
      ) : null}
      {onOpenInOrca ? (
        <ArrowRight className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <ExternalLink className="size-3.5 shrink-0" aria-hidden />
      )}
    </div>
  )
}

function KnownRepoLinkedPullRequestRow({
  pullRequest,
  link,
  repo
}: {
  pullRequest: LinearIssueLinkedPullRequest
  link: GitHubIssueOrPRLink
  repo: Repo
}): React.JSX.Element {
  // A failed or pending read keeps the row, falling back to Linear's title.
  const { state } = useNativeChatHoverPreview(
    linkedPullRequestReadKey(repo, link),
    () => readCachedLinkedPullRequest(repo, link),
    () => loadLinkedPullRequest(repo, link)
  )
  const item = state.status === 'ready' ? state.value : null
  return (
    <LinearIssueLinkedPullRequestRow
      pullRequest={pullRequest}
      item={item}
      onOpenInOrca={() => openLinkedPullRequestInOrca(repo, link, pullRequest, item)}
      onOpenChecks={() => openLinkedPullRequestInOrca(repo, link, pullRequest, item, 'checks')}
    />
  )
}

function LinkedPullRequestRows({
  pullRequests
}: {
  pullRequests: readonly LinearIssueLinkedPullRequest[]
}): React.JSX.Element {
  // Matches a project's GitHub origin first, else its upstream, as other GitHub links do.
  const { lookupSlug } = useRepoSlugIndex()
  return (
    <>
      {pullRequests.map((pullRequest) => {
        const link = parseGitHubIssueOrPRLink(pullRequest.url)
        const repo =
          link?.type === 'pr'
            ? lookupSlug(`${link.slug.owner}/${link.slug.repo}`, link.slug.host).find(isGitRepoKind)
            : undefined
        return link && repo ? (
          <KnownRepoLinkedPullRequestRow
            key={`${pullRequest.id}:${linkedPullRequestReadKey(repo, link)}`}
            pullRequest={pullRequest}
            link={link}
            repo={repo}
          />
        ) : (
          <LinearIssueLinkedPullRequestRow
            key={pullRequest.id}
            pullRequest={pullRequest}
            item={null}
          />
        )
      })}
    </>
  )
}

export function LinearIssueLinkedPullRequestsSection({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="mt-10 max-w-[820px]">
      <h2 className="mb-2 px-1.5 text-xs font-medium text-muted-foreground">
        {t('auto.components.LinearIssueWorkspace.pullRequestsSection', 'Pull requests')}
      </h2>
      <div className="space-y-1">{children}</div>
    </section>
  )
}

export function LinearIssueLinkedPullRequests({
  issue
}: {
  issue: LinearIssue
}): React.JSX.Element | null {
  const pullRequests = issue.linkedPullRequests ?? []
  if (pullRequests.length === 0) {
    return null
  }
  return (
    <LinearIssueLinkedPullRequestsSection>
      <LinkedPullRequestRows pullRequests={pullRequests} />
    </LinearIssueLinkedPullRequestsSection>
  )
}
