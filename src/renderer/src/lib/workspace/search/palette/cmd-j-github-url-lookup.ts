import type { GitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '../../../work-items/github/github-work-item-source-lookup'

export async function lookupCmdJGitHubUrlWorkItem(args: {
  link: GitHubIssueOrPRLink
  repo: Pick<Repo, 'id' | 'path'> | null
  sourceContext: TaskSourceContext | null
  /** A pasted link is a user act: it may start a stopped WSL distro (E9). */
  wakeWslDistro?: boolean
}): Promise<GitHubWorkItem | null> {
  if (!args.repo) {
    return null
  }
  try {
    return await lookupGitHubWorkItemByOwnerRepoForSource({
      repoPath: args.repo.path,
      repoId: args.repo.id,
      sourceContext: args.sourceContext,
      owner: args.link.slug.owner,
      repo: args.link.slug.repo,
      ...(args.link.slug.host ? { host: args.link.slug.host } : {}),
      number: args.link.number,
      type: args.link.type,
      ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
    })
  } catch {
    return null
  }
}
