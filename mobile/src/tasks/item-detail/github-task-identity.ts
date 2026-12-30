import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubWorkItem } from '../mobile-tasks-provider-detail-types'
import {
  githubWorkItemTargetKey,
  resolveGitHubWorkItemTarget,
  matchesGitHubWorkItemTarget
} from '../../../../src/shared/github/work-items/work-item-target'

export function githubTaskKey(source: GitHubWorkItem): string {
  const target = resolveGitHubWorkItemTarget(source)
  return [source.repoId, target ? githubWorkItemTargetKey(target) : source.url].join('\0')
}

export function sameGitHubTask(
  current: TaskItem | null,
  item: Extract<TaskItem, { provider: 'github' }>
): current is Extract<TaskItem, { provider: 'github' }> {
  return (
    current?.provider === 'github' && githubTaskKey(current.source) === githubTaskKey(item.source)
  )
}

/** The item a status edit or refresh hands over as a new object is still the same item. */
export function taskItemIdentity(item: ActionableTaskItem): string {
  return item.provider === 'github' ? `github:${githubTaskKey(item.source)}` : item.key
}

/** A GitLab key names no project, and saved drafts use it; another project can have the same number. */
export function taskItemResultKey(item: ActionableTaskItem): string {
  const identity = taskItemIdentity(item)
  return item.provider === 'gitlab' ? `${identity}\0${item.source.url}` : identity
}

export function requireGitHubTaskTarget(source: GitHubWorkItem) {
  const target = resolveGitHubWorkItemTarget(source)
  if (!target || !matchesGitHubWorkItemTarget(source, target)) {
    throw new Error('Unable to identify this GitHub item. Open it again from Tasks.')
  }
  return target
}
