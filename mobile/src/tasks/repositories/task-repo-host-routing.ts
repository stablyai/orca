import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  routeRpcClientCalls,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { hostRepoId, twinRepoServer, withHostRepoIds } from './twin-repo-ids'

type RoutedRepo = { id: string; executionHostId?: ExecutionHostId | null }

export function taskRepoServer(repo: RoutedRepo | undefined): ExecutionHostId | undefined {
  const host = repo?.executionHostId ? parseExecutionHostId(repo.executionHostId) : null
  return host?.kind === 'runtime' ? host.id : undefined
}

function selectedRepoId(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null || !('repo' in params)) {
    return undefined
  }
  return typeof params.repo === 'string' && params.repo.startsWith('id:')
    ? params.repo.slice('id:'.length)
    : undefined
}

// Route id-selected repos to their owning server: a twin's id names it, other unlisted ids remain desktop-owned.
export function routeTaskRepoCalls(
  client: RpcClient,
  repos: () => readonly RoutedRepo[]
): RpcClient {
  const serverOf = (params: unknown) => {
    const repoId = selectedRepoId(params)
    return repoId === undefined
      ? undefined
      : (twinRepoServer(repoId) ?? taskRepoServer(repos().find((repo) => repo.id === repoId)))
  }
  const hostIds = sendHostRepoIds(client)
  return {
    ...routeRpcClientCalls(hostIds, serverOf),
    // Callers key connection state on the routed client, so only a twin's route gets the id-rewriting one.
    requestRoute: (params) => {
      const server = serverOf(params)
      if (!server) {
        return { client }
      }
      const repoId = selectedRepoId(params)
      const isTwin = repoId !== undefined && hostRepoId(repoId) !== repoId
      return {
        client: scopeRpcClientToExecutionHost(isTwin ? hostIds : client, server),
        intermediary: client
      }
    }
  }
}

function sendHostRepoIds(client: RpcClient): RpcClient {
  return {
    ...routeRpcClientCalls(client, () => undefined),
    sendRequest: (method, params, options) =>
      client.sendRequest(method, withHostRepoIds(params), options),
    subscribe: (method, params, onData, options) =>
      client.subscribe(method, withHostRepoIds(params), onData, options)
  }
}

export function taskRepoClient(client: RpcClient, repo: RoutedRepo): RpcClient {
  const server = taskRepoServer(repo)
  return server ? scopeRpcClientToExecutionHost(client, server) : client
}
