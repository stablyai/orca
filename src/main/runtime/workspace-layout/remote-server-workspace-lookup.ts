import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { environmentIdOfHost } from './remote-server-layout-ownership-port'

type SessionCacheEntry = {
  readonly cache: {
    get(key: string): unknown
    keys(): string[]
  }
}

const EMPTY_HOSTS: readonly ExecutionHostId[] = []

export function hasWorkspaceForRepo(
  pureClientEnvs: ReadonlyMap<string, unknown>,
  sessions: ReadonlyMap<string, SessionCacheEntry>,
  hostId: ExecutionHostId,
  repoId: string
): boolean {
  const envId = environmentIdOfHost(hostId)
  return Boolean(
    envId &&
    pureClientEnvs.has(envId) &&
    sessions
      .get(envId)
      ?.cache.keys()
      .some((key) => key.startsWith(`${repoId}::`))
  )
}

/** Active pure-client hosts whose in-memory session cache currently holds `worktreeId`. */
export function hostsForWorkspace(
  pureClientEnvs: ReadonlyMap<string, unknown>,
  sessions: ReadonlyMap<string, SessionCacheEntry>,
  worktreeId: string
): readonly ExecutionHostId[] {
  if (pureClientEnvs.size === 0) {
    return EMPTY_HOSTS
  }
  let first: ExecutionHostId | null = null
  let multiple: ExecutionHostId[] | null = null
  for (const envId of pureClientEnvs.keys()) {
    if (sessions.get(envId)?.cache.get(worktreeId) === undefined) {
      continue
    }
    const hostId = toRuntimeExecutionHostId(envId)
    if (first === null) {
      first = hostId
    } else if (multiple === null) {
      multiple = [first, hostId]
    } else {
      multiple.push(hostId)
    }
  }
  return multiple ?? (first ? [first] : EMPTY_HOSTS)
}
