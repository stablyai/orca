import type { Repo } from '../../../../../src/shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import {
  foldProjectHostText,
  matchProjectHostQuery,
  scoreProjectHostQuery
} from '../../../../../src/shared/project-host-query'
import {
  getSelectedNewWorkspaceProjectOption,
  isNewWorkspaceCheckoutOption,
  type NewWorkspaceProjectOption,
  type NewWorkspaceRunTargetOption
} from './new-workspace-project-targets'

/** Id of a project row narrowed to one host, unique across hosts. */
export function newWorkspaceProjectHostRowId(projectId: string, hostId: string): string {
  return `${projectId}\u0000${hostId}`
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
    const match = matchProjectHostQuery(query, {
      name: option.label,
      detail: option.detail,
      hostLabels
    })
    if (!match) {
      return []
    }
    if (!match.hostIndexes) {
      return [{ row: option, score: scoreProjectHostQuery(query, projectText(option)) }]
    }
    // Picking a host-narrowed row also picks that host, so the run target follows the query.
    return match.hostIndexes.map((index) => ({
      row: {
        ...option,
        id: newWorkspaceProjectHostRowId(option.id, getRepoExecutionHostId(hostRepos[index])),
        detail: hostRowDetail(option, hostLabels[index]),
        repo: hostRepos[index]
      },
      score: scoreProjectHostQuery(query, projectText(option), hostLabels[index])
    }))
  })
  return byScore(scored)
}

// A clone's own row keeps its checkout detail, which names its host too, so same-named clones stay apart.
function hostRowDetail(option: NewWorkspaceProjectOption<SearchRepo>, hostLabel: string): string {
  return isNewWorkspaceCheckoutOption(option) && option.detail ? option.detail : hostLabel
}

function projectText(option: { label: string; detail?: string }) {
  return { name: option.label, detail: option.detail }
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
  const byOption = new Map<string, Map<string, TRepo>>()
  for (const repo of repos) {
    const optionId = getSelectedNewWorkspaceProjectOption(options, repo)?.id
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

export type NewWorkspaceQuickPick<TRepo extends SearchRepo> = {
  id: string
  label: string
  /** The host, or for a same-host clone its checkout detail. */
  detail: string
  repo: TRepo
}

/** One row per project and host, so a pick sets both; hostId narrows to that host's checkouts. */
export function quickPickNewWorkspaceTargets<TRepo extends SearchRepo>(
  options: readonly NewWorkspaceProjectOption<TRepo>[],
  repos: readonly TRepo[],
  query: string,
  hostLabelFor: (repo: TRepo) => string,
  hostId: string | null,
  limit: number
): NewWorkspaceQuickPick<TRepo>[] {
  const picks: { row: NewWorkspaceQuickPick<TRepo>; score: number }[] = []
  const hostReposOf = hostReposByOption(options, repos)
  for (const option of options) {
    const hostRepos = hostReposOf.get(option.id) ?? []
    const hostLabels = hostRepos.map(hostLabelFor)
    const match = matchProjectHostQuery(query, {
      name: option.label,
      detail: option.detail,
      hostLabels
    })
    if (!match) {
      continue
    }
    const indexes = match.hostIndexes ?? hostRepos.map((_, index) => index)
    for (const index of indexes) {
      const repo = hostRepos[index]
      const repoHostId = getRepoExecutionHostId(repo)
      if (hostId === null || repoHostId === hostId) {
        picks.push({
          row: {
            id: newWorkspaceProjectHostRowId(option.id, repoHostId),
            label: option.label,
            detail: hostRowDetail(option, hostLabels[index]),
            repo
          },
          score: scoreProjectHostQuery(query, projectText(option), hostLabels[index])
        })
      }
    }
  }
  return byScore(picks).slice(0, limit)
}

/** The hosts any project is set up on, in first-seen order, for quick host filters. */
export function listNewWorkspaceHosts<TRepo extends SearchRepo>(
  repos: readonly TRepo[],
  hostLabelFor: (repo: TRepo) => string
): { id: string; label: string }[] {
  const hosts = new Map<string, string>()
  for (const repo of repos) {
    const hostId = getRepoExecutionHostId(repo)
    if (!hosts.has(hostId)) {
      hosts.set(hostId, hostLabelFor(repo))
    }
  }
  return [...hosts].map(([id, label]) => ({ id, label }))
}
