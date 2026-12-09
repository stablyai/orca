import { useEffect, useState } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { listServerRepos, type ListedRepo } from './server-repos'

type ServerRepo<Repo> = Repo & { executionHostId: ExecutionHostId }

// Install each server’s answer independently so a slow server cannot block other lists; generation forces a refresh.
export function useServerReposWithSettled<Repo extends ListedRepo>(
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient>,
  active: boolean,
  generation = 0
): {
  reposByHost: ReadonlyMap<ExecutionHostId, ServerRepo<Repo>[]>
  settledHosts: ReadonlySet<ExecutionHostId>
} {
  const [reposByHost, setReposByHost] = useState<ReadonlyMap<ExecutionHostId, ServerRepo<Repo>[]>>(
    () => new Map()
  )
  const [settledHosts, setSettledHosts] = useState<ReadonlySet<ExecutionHostId>>(() => new Set())

  useEffect(() => {
    setReposByHost((previous) => {
      const kept = [...previous].filter(([host]) => serverClients.has(host))
      return kept.length === previous.size ? previous : new Map(kept)
    })
    setSettledHosts((previous) => {
      const kept = [...previous].filter((host) => serverClients.has(host))
      return kept.length === previous.size ? previous : new Set(kept)
    })
    if (!active) {
      return
    }
    let stale = false
    for (const [executionHostId, serverClient] of serverClients) {
      void listServerRepos<Repo>(executionHostId, serverClient)
        .catch(() => null)
        .then((listed) => {
          if (stale) {
            return
          }
          if (listed) {
            // An unchanged answer keeps the map, so readers keyed on it do not reload.
            setReposByHost((previous) =>
              JSON.stringify(previous.get(executionHostId)) === JSON.stringify(listed)
                ? previous
                : new Map(previous).set(executionHostId, listed)
            )
          }
          setSettledHosts((previous) =>
            previous.has(executionHostId) ? previous : new Set(previous).add(executionHostId)
          )
        })
    }
    return () => {
      stale = true
    }
  }, [active, generation, serverClients])

  return { reposByHost, settledHosts }
}

export function useServerRepos<Repo extends ListedRepo>(
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient>,
  active: boolean,
  generation = 0
): ReadonlyMap<ExecutionHostId, ServerRepo<Repo>[]> {
  return useServerReposWithSettled<Repo>(serverClients, active, generation).reposByHost
}
