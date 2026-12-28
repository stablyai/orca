import type { WorkspaceAttachment } from '../../../../src/shared/worktree/types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { urlScope } from './task-workspace-project'
import {
  pickBetter,
  putBest,
  type RankedWorkspace,
  type RepoTaskBucket
} from './task-workspace-ranking'

// Gitea has no project identity yet: the page address decides, else the repository.
function giteaPageScope(url?: string): string {
  return url ? urlScope(url).toLowerCase() : ''
}

export function indexGiteaTask(
  bucket: RepoTaskBucket,
  repoId: string,
  attachment: WorkspaceAttachment,
  ranked: RankedWorkspace
) {
  const scope = giteaPageScope(attachment.url)
  putBest(bucket.byRepoAny, repoId, ranked)
  if (scope) {
    putBest((bucket.byUrlScope ??= new Map()), scope, ranked)
  } else {
    putBest((bucket.byRepoWithoutUrl ??= new Map()), repoId, ranked)
  }
}

export function workspaceForGiteaTask(
  bucket: RepoTaskBucket,
  { source }: Extract<TaskItem, { provider: 'gitea' }>
) {
  const scope = giteaPageScope(source.url)
  const best = scope
    ? pickBetter(bucket.byUrlScope?.get(scope), bucket.byRepoWithoutUrl?.get(source.repoId))
    : bucket.byRepoAny.get(source.repoId)
  return best?.workspace ?? null
}
