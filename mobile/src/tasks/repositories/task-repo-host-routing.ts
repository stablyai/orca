import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  routeRpcClientCalls,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { twinRepoServer, withHostRepoIds } from './twin-repo-ids'

type RoutedRepo = { id: string; executionHostId?: ExecutionHostId | null }

export function taskRepoServer(repo: RoutedRepo | undefined): ExecutionHostId | undefined {
  const host = repo?.executionHostId ? canonicalExecutionHostId(repo.executionHostId) : null
  return host?.startsWith('runtime:') ? host : undefined
}

function selectedRepoId(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null || !('repo' in params)) {
    return undefined
  }
  return typeof params.repo === 'string' && params.repo.startsWith('id:')
    ? params.repo.slice('id:'.length)
    : undefined
}

export function routeTaskRepoCalls(client: RpcClient): RpcClient {
  const serverOf = (params: unknown) => {
    const repoId = selectedRepoId(params)
    return repoId === undefined ? undefined : twinRepoServer(repoId)
  }
  const hostIds = sendHostRepoIds(client)
  return {
    ...routeRpcClientCalls(hostIds, serverOf),
    // Callers key connection state on the routed client, so only a server route needs its ids rewritten.
    requestRoute: (params) => {
      const server = serverOf(params)
      if (!server) {
        return { client }
      }
      return {
        client: scopeRpcClientToExecutionHost(hostIds, server),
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
