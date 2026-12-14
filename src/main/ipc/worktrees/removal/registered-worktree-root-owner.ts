import { resolve } from 'node:path'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { hasRemoteFilesystemOwner } from '../../filesystem/access/remote-filesystem-owner'

export type RegisteredOwner = {
  repoId: string
  executionHostId: ExecutionHostId
  listed: Set<string> | null
  /** The WSL distro whose Git produced `listed`; undefined is host Git. */
  listedWslDistro: string | undefined
  recovered: Set<string>
  aliases: Map<string, Set<string>>
  revision: number
  dirty: boolean
}

export function createRegisteredOwner(
  repoId: string,
  executionHostId: ExecutionHostId,
  revision: number
): RegisteredOwner {
  return {
    repoId,
    executionHostId,
    listed: null,
    listedWslDistro: undefined,
    recovered: new Set(),
    aliases: new Map(),
    revision,
    dirty: true
  }
}

export function getWorktreeRootOwnerKey(repo: Repo): string {
  return JSON.stringify([repo.id, resolve(repo.path), getRepoExecutionHostId(repo)])
}

// Apply the same host-owner allow-list to roots discovered by Git as to direct repo paths.
export function getLocalWorktreeRootOwners(repos: readonly Repo[]): Map<string, Repo> {
  return new Map(
    repos
      .filter((repo) => !hasRemoteFilesystemOwner(repo))
      .map((repo) => [getWorktreeRootOwnerKey(repo), repo])
  )
}

export function resolveWorktreeRootOwner(
  repos: readonly Repo[],
  repo: Repo | string,
  owners: ReadonlyMap<string, Repo>
): string | undefined {
  // ID-only callers are safe only when the entire catalog has one matching row.
  if (typeof repo === 'string') {
    const matches = repos.filter((candidate) => candidate.id === repo)
    if (matches.length !== 1) {
      return undefined
    }
    repo = matches[0]
  }
  const key = getWorktreeRootOwnerKey(repo)
  return !repo.connectionId && owners.has(key) ? key : undefined
}
