import type { GitHubPRMergeMethodSettings } from '#shared/github/pull-requests/pull-request-types'
import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import type { HostedReviewItem, ProjectMergeStart } from '../mobile-tasks-project-workspace-types'
import { githubTaskKey } from '../item-detail/github-task-identity'

/** The commit a merge is fenced to, and the methods its repository allows. `headSha` is missing only from a host too old to report it. */
export type MergeHead = {
  headSha: string | undefined
  mergeMethodSettings?: GitHubPRMergeMethodSettings
}

/** Null until the shown details, or the row the list gave, name the commit: a merge waits for that. */
export function itemMergeHead(
  item: HostedReviewItem,
  detail: DetailPayload | null
): MergeHead | null {
  if (item.provider === 'gitlab') {
    return detail?.provider === 'gitlab' ? { headSha: detail.headSha } : null
  }
  const loaded = detail?.provider === 'github' && detail.targetKey === githubTaskKey(item.source)
  const headSha = (loaded ? detail.headSha : undefined) ?? item.source.headSha
  const mergeMethodSettings =
    (loaded ? detail.mergeMethodSettings : undefined) ?? item.source.mergeMethodSettings
  return loaded || headSha ? { headSha, mergeMethodSettings } : null
}

/** The same for a board row, whose list names neither the commit nor the allowed merge methods. */
export function projectRowMergeHead(
  detail: DetailPayload | null
): Omit<ProjectMergeStart, 'row'> | null {
  return detail?.provider === 'github'
    ? { headSha: detail.headSha, mergeMethodSettings: detail.mergeMethodSettings }
    : null
}
