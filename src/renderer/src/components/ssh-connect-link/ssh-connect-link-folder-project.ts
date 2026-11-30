import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { SshConnectionState } from '../../../../shared/remote-runtime/ssh/ssh-types'

type LinkedRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>

/** The Orca server a connected SSH host keeps its projects on; null while connecting, on the relay, or without one. */
export function sshHostServerEnvironmentId(
  state: Pick<SshConnectionState, 'status' | 'managedServer'> | undefined
): string | null {
  if (state?.status !== 'connected' || state.managedServer?.kind !== 'managed') {
    return null
  }
  return state.managedServer.environmentId.trim() || null
}

export function findSshServerFolderProject<T extends LinkedRepo>(
  repos: readonly T[],
  environmentId: string,
  path: string
): T | undefined {
  const hostId = toRuntimeExecutionHostId(environmentId)
  return repos.find((repo) => repo.path === path && getRepoExecutionHostId(repo) === hostId)
}

/**
 * The project a link may open without asking: one already set up at exactly that folder on the
 * server of that host, while it is connected. Anything else would connect or add, so it asks.
 */
export function findSshLinkedFolderProject<T extends LinkedRepo>(args: {
  path: string
  state: Pick<SshConnectionState, 'status' | 'managedServer'> | undefined
  repos: readonly T[]
}): { repo: T; environmentId: string } | null {
  const environmentId = sshHostServerEnvironmentId(args.state)
  const repo = environmentId
    ? findSshServerFolderProject(args.repos, environmentId, args.path)
    : undefined
  return repo && environmentId ? { repo, environmentId } : null
}
