import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { gitLabRepoKey } from './gitlab-task-repo-selector'

type ListResult = PromiseSettledResult<{ items: GitLabWorkItem[]; error?: { message: string } }>
export function mergeGitLabTaskRows(
  selectedRepos: readonly Repo[],
  eligibleRepos: readonly Repo[],
  results: ListResult[],
  keptItems: readonly GitLabWorkItem[]
): { merged: GitLabWorkItem[]; errs: string[] } {
  const merged: GitLabWorkItem[] = []
  const errs: string[] = []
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
    const r = byRepo.get(repo)
    if (!r || r.status !== 'fulfilled' || r.value.error) {
      merged.push(...(previous.get(gitLabRepoKey(repo.id, repoHostId)) ?? []))
    }
    if (!r) {
      continue
    }
    if (r.status !== 'fulfilled') {
      errs.push(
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
      errs.push(r.value.error.message)
    }
  }
  merged.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  return { merged, errs }
}
