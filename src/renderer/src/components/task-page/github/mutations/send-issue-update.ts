import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubIssueUpdate } from '#shared/work-items/issue-mutation-types'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import { translate } from '@/i18n/i18n'
import type { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

/** Sends a change to the repository the issue's own link names, else to the row's repository. */
export async function sendTaskPageGitHubIssueUpdate({
  item,
  link,
  repo,
  target,
  sourceContext,
  updates
}: {
  item: GitHubWorkItem
  link: ReturnType<typeof parseGitHubIssueOrPRLink>
  repo: Repo | null
  target: ReturnType<typeof getGitHubRepoRoutingTarget>
  sourceContext?: TaskSourceContext | null
  updates: GitHubIssueUpdate
}) {
  // URL-sourced rows need slug-aware writes to preserve close reasons and duplicates.
  if (link?.slug) {
    return gitHubSlugApiForTarget(target).updateIssueBySlug({
      owner: link.slug.owner,
      repo: link.slug.repo,
      host: githubProjectHost(link.slug.host),
      number: item.number,
      updates,
      wakeWslDistro: true
    })
  }
  if (!repo) {
    throw new Error(
      translate(
        'auto.components.TaskPage.noGitHubRepositoryContext',
        'No GitHub repository context available for this issue.'
      )
    )
  }
  if (target.kind === 'environment') {
    const runtimeRepoId =
      sourceContext?.provider === 'github' ? (sourceContext.repoId ?? repo.id) : repo.id
    return callRuntimeRpc(
      target,
      'github.updateIssue',
      { repo: runtimeRepoId, number: item.number, updates },
      { timeoutMs: 30_000 }
    )
  }
  return window.api.gh.updateIssue({
    repoPath: repo.path,
    repoId: repo.id,
    sourceContext,
    number: item.number,
    updates
  })
}
