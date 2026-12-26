import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isSavedHostCatalogRow } from './saved-host-catalog-rows'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'

/** The host's projects its server lists too, by their path on the host, each with its id there. */
export function sshRepoIdsOnServer(
  repos: readonly Repo[],
  targetId: string,
  environmentId: string
): ReadonlyMap<string, string> {
  const sshHostId = toSshExecutionHostId(targetId)
  const serverHostId = toRuntimeExecutionHostId(environmentId)
  const serverIdByPath = new Map(
    repos.flatMap((repo) =>
      // A `connectionId` there names an SSH host of the server's own; a saved row proves no answer.
      getRepoExecutionHostId(repo) === serverHostId &&
      !repo.connectionId &&
      !isSavedHostCatalogRow(repo)
        ? [[normalizeRuntimePathForComparison(repo.path), repo.id] as const]
        : []
    )
  )
  return new Map(
    repos.flatMap((repo) => {
      const serverId = serverIdByPath.get(normalizeRuntimePathForComparison(repo.path))
      return getRepoExecutionHostId(repo) === sshHostId && serverId !== undefined
        ? [[repo.id, serverId] as const]
        : []
    })
  )
}

/** This computer lists a moved project again with every refresh while it holds others no move took. */
export function withoutSshReposOnServer(
  repos: readonly Repo[],
  { serverByUnmovedSshHost }: Pick<AppState, 'serverByUnmovedSshHost'>
): readonly Repo[] {
  let kept = repos
  for (const [targetId, environmentId] of Object.entries(serverByUnmovedSshHost)) {
    const moved = sshRepoIdsOnServer(kept, targetId, environmentId)
    if (moved.size > 0) {
      const hostId = toSshExecutionHostId(targetId)
      kept = kept.filter((repo) => getRepoExecutionHostId(repo) !== hostId || !moved.has(repo.id))
    }
  }
  return kept
}

type ConvertedHostRows = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'detectedWorktreesByRepo' | 'contestedPrimaryHostBySessionKey'
>

/** Remove relay-era catalog rows hidden by main but retained by local refresh. Preserve session/terminals under their source host partition or ownerless saves move them local as stale source state. Runtime-owned primary rows belong to destination and stay. */
export function withoutConvertedSshHostRows(
  state: ConvertedHostRows,
  targetId: string,
  /** Only the rows of these projects; every row of the host when absent. */
  repoIds?: Pick<ReadonlyMap<string, string>, 'has'>
): Partial<ConvertedHostRows> {
  const hostId = toSshExecutionHostId(targetId)
  const goes = (repoId: string): boolean => !repoIds || repoIds.has(repoId)
  const pinned = Object.entries(state.worktreesByRepo)
    .flatMap(([repoId, worktrees]) => (goes(repoId) ? worktrees : []))
    .filter(
      (worktree) =>
        worktree.hostId === hostId &&
        parseExecutionHostId(state.contestedPrimaryHostBySessionKey[worktree.id])?.kind !==
          'runtime'
    )
  const repos = state.repos.filter(
    (repo) => getRepoExecutionHostId(repo) !== hostId || !goes(repo.id)
  )
  const worktreesByRepo = withoutHostRows(state.worktreesByRepo, hostId, goes)
  let detectedChanged = false
  const detectedWorktreesByRepo = Object.fromEntries(
    Object.entries(state.detectedWorktreesByRepo).map(([repoId, result]) => {
      if (!goes(repoId)) {
        return [repoId, result]
      }
      const worktrees = result.worktrees.filter((worktree) => worktree.hostId !== hostId)
      if (worktrees.length === result.worktrees.length) {
        return [repoId, result]
      }
      detectedChanged = true
      return [repoId, { ...result, worktrees }]
    })
  )
  return {
    ...(repos.length === state.repos.length ? {} : { repos }),
    ...(worktreesByRepo === state.worktreesByRepo ? {} : { worktreesByRepo }),
    ...(detectedChanged ? { detectedWorktreesByRepo } : {}),
    ...(pinned.length > 0
      ? {
          contestedPrimaryHostBySessionKey: {
            ...state.contestedPrimaryHostBySessionKey,
            ...Object.fromEntries(pinned.map((worktree) => [worktree.id, hostId]))
          }
        }
      : {})
  }
}

function withoutHostRows<T extends { hostId?: string }>(
  rowsByRepo: Record<string, T[]>,
  hostId: string,
  goes: (repoId: string) => boolean
): Record<string, T[]> {
  let changed = false
  const next: Record<string, T[]> = {}
  for (const [repoId, rows] of Object.entries(rowsByRepo)) {
    const kept = goes(repoId) ? rows.filter((row) => row.hostId !== hostId) : rows
    changed ||= kept.length !== rows.length
    next[repoId] = kept.length === rows.length ? rows : kept
  }
  return changed ? next : rowsByRepo
}
