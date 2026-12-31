import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  foldProjectHostText,
  matchProjectHostQuery,
  scoreProjectHostQuery
} from '#shared/project-host-query'
import {
  isNewWorkspaceCheckoutOptionId,
  newWorkspaceProjectOptionIdLookup,
  type NewWorkspaceProjectOption,
  type NewWorkspaceRunTargetOption
} from './new-workspace-project-targets'

// Checkout ids already hold NUL (repo host identity), so the prefix is what marks a host row.
const HOST_ROW_ID_PREFIX = 'project-host-row:'

/** Id of a project row narrowed to one host, unique across hosts. */
export function newWorkspaceProjectHostRowId(projectId: string, hostId: string): string {
  return `${HOST_ROW_ID_PREFIX}${projectId}\u0000${hostId}`
}

/** Whether a picked row named its host, as a host search lists it. */
export function isNewWorkspaceProjectHostRowId(id: string): boolean {
  return id.startsWith(HOST_ROW_ID_PREFIX)
}

type SearchRepo = Pick<Repo, 'id' | 'displayName' | 'path'> &
  Partial<Pick<Repo, 'connectionId' | 'executionHostId' | 'upstream' | 'gitRemoteIdentity'>>

/** Projects matching the query; naming a host turns a project into one row per matching host. */
export function searchNewWorkspaceProjectOptions<TRepo extends SearchRepo>(
  options: readonly NewWorkspaceProjectOption<TRepo>[],
  repos: readonly TRepo[],
  query: string,
  hostLabelFor: (repo: TRepo) => string
): NewWorkspaceProjectOption<TRepo>[] {
  if (query.trim() === '') {
    return [...options]
  }
  const hostReposOf = hostReposByOption(options, repos)
  const scored = options.flatMap((option) => {
    const hostRepos = hostReposOf.get(option.id) ?? []
    const hostLabels = hostRepos.map(hostLabelFor)
    const text = projectText(option)
    const match = matchProjectHostQuery(query, { ...text, hostLabels })
    if (!match) {
      return []
    }
    if (!match.hostIndexes) {
      return [{ row: option, score: scoreProjectHostQuery(query, text) }]
    }
    // Picking a host-narrowed row also picks that host, so the run target follows the query.
    return match.hostIndexes.map((index) => ({
      row: {
        ...option,
        id: newWorkspaceProjectHostRowId(option.id, getRepoExecutionHostId(hostRepos[index])),
        // The host and checkout path, as the Run on picker shows them: a label or provider alone can repeat.
        detail: `${hostLabels[index]} · ${hostRepos[index].path}`,
        repo: hostRepos[index]
      },
      score: scoreProjectHostQuery(query, text, hostLabels[index])
    }))
  })
  return byScore(scored)
}

// A checkout's detail starts with its host label; match only its path so naming the host picks it.
function projectText(option: NewWorkspaceProjectOption<SearchRepo>) {
  const detail = isNewWorkspaceCheckoutOptionId(option.id) ? option.repo.path : option.detail
  return { name: option.label, detail }
}

// Array sort is stable, so equal scores keep the list's own order.
function byScore<T>(scored: readonly { row: T; score: number }[]): T[] {
  return [...scored].sort((a, b) => b.score - a.score).map(({ row }) => row)
}

export function searchNewWorkspaceRunTargetOptions<TRepo extends SearchRepo>(
  options: readonly NewWorkspaceRunTargetOption<TRepo>[],
  query: string
): NewWorkspaceRunTargetOption<TRepo>[] {
  const words = foldProjectHostText(query.trim()).split(/\s+/).filter(Boolean)
  return options.filter((option) => {
    const text = foldProjectHostText(`${option.label} ${option.detail}`)
    return words.every((word) => text.includes(word))
  })
}

// A repo belongs to the row it picks, so a clone with its own checkout row is not offered twice.
// Grouped once per search: one repo per host for each row.
function hostReposByOption<TRepo extends SearchRepo>(
  options: readonly NewWorkspaceProjectOption<TRepo>[],
  repos: readonly TRepo[]
): Map<string, TRepo[]> {
  const optionIdOf = newWorkspaceProjectOptionIdLookup(options)
  const byOption = new Map<string, Map<string, TRepo>>()
  for (const repo of repos) {
    const optionId = optionIdOf(repo)
    if (optionId === undefined) {
      continue
    }
    const byHost = byOption.get(optionId) ?? new Map<string, TRepo>()
    const hostId = getRepoExecutionHostId(repo)
    if (!byHost.has(hostId)) {
      byHost.set(hostId, repo)
    }
    byOption.set(optionId, byHost)
  }
  return new Map([...byOption].map(([id, byHost]) => [id, [...byHost.values()]]))
}
