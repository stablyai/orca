import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { ClassifiedError } from '#shared/errors/classified-error'
import { isGitHubBackedRepo } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { gitLabRepoKey } from './gitlab-task-repo-selector'

type ListResult = PromiseSettledResult<{
  items: GitLabWorkItem[]
  error?: ClassifiedError
}>

export type GitLabPartialFailure = { failed: number; total: number; reason: string }

export type GitLabTaskFailures = {
  errors: ReadonlyMap<string, string>
  /** Repos whose rows are missing for a known reason, worth saying even when others loaded. */
  failed: ReadonlySet<string>
}

export function mergeGitLabTaskRows(
  selectedRepos: readonly Repo[],
  eligibleRepos: readonly Repo[],
  results: ListResult[],
  keptItems: readonly GitLabWorkItem[],
  previousFailures?: GitLabTaskFailures
): {
  merged: GitLabWorkItem[]
  failures: GitLabTaskFailures
  partialFailure: GitLabPartialFailure | null
} {
  const merged: GitLabWorkItem[] = []
  const errors = new Map<string, string>()
  const failed = new Set<string>()
  const previous = new Map<string, GitLabWorkItem[]>()
  for (const item of keptItems) {
    if (!item.repoId || !item.repoHostId) {
      continue
    }
    const key = gitLabRepoKey(item.repoId, item.repoHostId)
    const group = previous.get(key)
    if (group) {
      group.push(item)
    } else {
      previous.set(key, [item])
    }
  }
  const byRepo = new Map(eligibleRepos.map((repo, index) => [repo, results[index]]))
  for (const repo of selectedRepos) {
    const repoHostId = getRepoExecutionHostId(repo)
    const key = gitLabRepoKey(repo.id, repoHostId)
    const r = byRepo.get(repo)
    if (!r || r.status !== 'fulfilled' || r.value.error) {
      merged.push(...(previous.get(key) ?? []))
    }
    if (!r) {
      const prior = previousFailures?.errors.get(key)
      if (prior) {
        errors.set(key, prior)
      }
      if (previousFailures?.failed.has(key)) {
        failed.add(key)
      }
      continue
    }
    if (r.status !== 'fulfilled') {
      // Why: an unreachable host refuses the read before it can say the repo has no GitLab project.
      if (!isGitHubBackedRepo(repo)) {
        failed.add(key)
      }
      errors.set(
        key,
        readIpcErrorDetail(r.reason) ??
          translate(
            'auto.components.TaskPage.gitlabLoadFailed',
            'Could not load GitLab work items. Refresh to try again.'
          )
      )
      continue
    }
    for (const item of r.value.items) {
      merged.push({
        ...item,
        repoId: repo.id,
        repoHostId
      })
    }
    if (r.value.error) {
      errors.set(key, r.value.error.message)
      // Why not 'unknown': a mixed selection's non-GitLab repo can answer that.
      if (r.value.error.type !== 'unknown') {
        failed.add(key)
      }
    }
  }
  merged.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  const [firstFailed] = failed
  return {
    merged,
    failures: { errors, failed },
    partialFailure:
      merged.length > 0 && firstFailed !== undefined
        ? {
            failed: failed.size,
            total: selectedRepos.length,
            reason: errors.get(firstFailed) ?? ''
          }
        : null
  }
}
