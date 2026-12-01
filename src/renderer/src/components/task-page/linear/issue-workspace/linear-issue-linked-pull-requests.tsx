import React, { createElement } from 'react'
import { ArrowRight, ExternalLink, GitPullRequest } from 'lucide-react'

import { getReviewStateIcon } from '@/components/github/review-state-presentation'
import { useNativeChatHoverPreview } from '@/components/native-chat/links/previews/use-native-chat-hover-preview'
import { TaskPageGitHubWorkItemStateBadge } from '@/components/task-page/github/listing/task-page-github-work-item-status-badge'
import { PRChecksCell } from '@/components/task-page/github/pull-requests/ChecksCell'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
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

export function LinearIssueLinkedPullRequestRow({
  pullRequest,
  item,
  opensInOrca,
  onOpen,
  onOpenChecks = noop
}: {
  pullRequest: LinearIssueLinkedPullRequest
  /** GitHub's answer for a repo Orca knows; null shows what Linear recorded. */
  item: GitHubWorkItem | null
  opensInOrca: boolean
  onOpen: (event?: React.MouseEvent) => void
  onOpenChecks?: () => void
}): React.JSX.Element {
  const reference = getLinkedPullRequestReference(pullRequest.url)
  const showChecks = item?.checksSummary && (item.state === 'open' || item.state === 'draft')
  return (
    // Why: a div, not a <button>, because the checks pill is a button of its own.
    <div
      role="button"
      tabIndex={0}
      onClick={(event) => onOpen(event)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          onOpen()
        }
      }}
      title={pullRequest.url}
      className="flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {createElement((item && getReviewStateIcon(item.state)) ?? GitPullRequest, {
        className: 'size-3.5 shrink-0'
      })}
      {reference ? <span className="shrink-0 font-mono text-xs">{reference}</span> : null}
      <span className="min-w-0 flex-1 truncate">{item?.title || pullRequest.title}</span>
      {item ? (
        <TaskPageGitHubWorkItemStateBadge item={item} className="shrink-0" />
      ) : pullRequest.subtitle ? (
        <span className="max-w-[30%] shrink-0 truncate text-xs">{pullRequest.subtitle}</span>
      ) : null}
      {showChecks ? (
        <span className="flex shrink-0">
          <PRChecksCell item={item} onOpen={onOpenChecks} onLoadChecks={noop} />
        </span>
      ) : null}
      {opensInOrca ? (
        <ArrowRight className="size-3.5 shrink-0" />
      ) : (
        <ExternalLink className="size-3.5 shrink-0" />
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
      opensInOrca
      onOpen={() => openLinkedPullRequestInOrca(repo, link, pullRequest, item)}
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
            opensInOrca={false}
            onOpen={(event) => openAppHttpLink(pullRequest.url, { event })}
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
