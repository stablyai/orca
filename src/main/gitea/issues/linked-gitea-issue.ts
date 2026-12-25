import type { GiteaIssue } from '../../../shared/gitea/gitea-types'
import type { WorkspaceLinkedItem } from '../../../shared/worktree/types'
import type { GiteaRepoRef } from '../repository-ref'
import { resolveGiteaRepoTarget, type GiteaRepoTarget } from '../requests/gitea-repo-target'
import { getGiteaIssue } from './gitea-issues'

function parseUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

function isSameIssueUrl(a: URL, b: URL): boolean {
  return a.host === b.host && a.pathname.toLowerCase() === b.pathname.toLowerCase()
}

function isIssueOfRepo(link: URL, repo: GiteaRepoRef, number: number): boolean {
  const issue = parseUrl(`${repo.webBaseUrl}/${repo.owner}/${repo.repo}/issues/${number}`)
  if (!issue) {
    return false
  }
  // An SSH remote cannot name the web port.
  if (!repo.explicitHttpRemote) {
    issue.port = link.port
  }
  return isSameIssueUrl(link, issue)
}

/** `undefined` when the linked issue belongs to a repository other than this checkout's origin. */
export async function getLinkedGiteaIssue(
  target: GiteaRepoTarget,
  linked: Pick<WorkspaceLinkedItem, 'number' | 'url'>
): Promise<GiteaIssue | null | undefined> {
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return undefined
  }
  const link = parseUrl(linked.url)
  const issue = await getGiteaIssue(target, linked.number).catch(() => null)
  if (!link || isIssueOfRepo(link, repo, linked.number)) {
    return issue
  }
  // The server may publish its pages under a subpath or host the remote does not show.
  const published = issue && parseUrl(issue.url)
  return published && isSameIssueUrl(link, published) ? issue : undefined
}
