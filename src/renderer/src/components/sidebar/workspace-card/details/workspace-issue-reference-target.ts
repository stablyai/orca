import { parseSavedGitHubItemLink, type RepoSlug } from '#shared/github/repositories/links'
import { parseGitLabIssueOrMRLink, type ProjectSlug } from '#shared/new-workspace/gitlab-links'
import { isLinkedIssueNumber } from '#shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { Worktree } from '#shared/worktree/types'

export type IssueReferenceProps = { githubRepo?: RepoSlug; gitlabProject?: ProjectSlug }

type LinkedIssues = Pick<
  Worktree,
  'linkedIssue' | 'linkedGitLabIssue' | 'linkedWorkItem' | 'linkedItems'
>

function currentIssue(
  workspace: LinkedIssues
): { provider: 'github' | 'gitlab'; number: number } | null {
  const { linkedIssue, linkedGitLabIssue } = workspace
  const github = isLinkedIssueNumber(linkedIssue)
  const gitlab = isLinkedIssueNumber(linkedGitLabIssue)
  if (github === gitlab) {
    return null
  }
  return github
    ? { provider: 'github', number: linkedIssue }
    : gitlab
      ? { provider: 'gitlab', number: linkedGitLabIssue }
      : null
}

/** Parsed slugs keep the URL's escapes and the linker encodes again, so decode exactly once. */
function decodeGitHubSlug(slug: RepoSlug): RepoSlug | null {
  try {
    const owner = decodeURIComponent(slug.owner)
    const repo = decodeURIComponent(slug.repo)
    return owner.includes('/') || repo.includes('/') ? null : { ...slug, owner, repo }
  } catch {
    return null
  }
}

function propsFromLink(
  link: { provider: string; url?: string } | null | undefined
): IssueReferenceProps | null {
  // The linker writes https links only, which an http-only server may not answer.
  if (!link?.url || /^http:/i.test(link.url)) {
    return null
  }
  if (link.provider === 'github') {
    const parsed = parseSavedGitHubItemLink(link.url)?.slug
    const slug = parsed && decodeGitHubSlug(parsed)
    return slug ? { githubRepo: slug } : null
  }
  if (link.provider === 'gitlab') {
    const slug = parseGitLabIssueOrMRLink(link.url)?.slug
    return slug ? { gitlabProject: slug } : null
  }
  return null
}

/** Where a bare `#123` in a workspace note resolves. Only a stored URL proves the host
 *  (GHES, self-hosted GitLab). A stored item that is not the currently linked issue is stale,
 *  so the note renders plain text rather than a wrong link. */
export function resolveWorkspaceIssueReferenceProps(
  workspace: LinkedIssues | null | undefined,
  review: { provider: string; url?: string } | null | undefined
): IssueReferenceProps {
  if (!workspace) {
    return {}
  }
  const current = currentIssue(workspace)
  if (!current) {
    const { linkedWorkItem: item, linkedIssue, linkedGitLabIssue } = workspace
    const isCleared =
      item?.type === 'issue' &&
      item.number !== (item.provider === 'gitlab' ? linkedGitLabIssue : linkedIssue)
    return (isCleared ? null : propsFromLink(item)) ?? propsFromLink(review) ?? {}
  }
  // A review can live in another project than the issue, so it does not say where `#N` points.
  return (
    [workspace.linkedWorkItem, ...(workspace.linkedItems ?? [])]
      .filter(
        (item) =>
          item?.type === 'issue' &&
          item.provider === current.provider &&
          item.number === current.number
      )
      .map(propsFromLink)
      .find((props) => props !== null) ?? {}
  )
}
