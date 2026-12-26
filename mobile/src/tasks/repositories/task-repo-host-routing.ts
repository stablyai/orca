import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  routeRpcClientCalls,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { withHostRepoIds } from './twin-repo-ids'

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

// Route id-selected repos to their owning server; unlisted ids remain desktop-owned until listing resolves.
export function routeTaskRepoCalls(
  client: RpcClient,
  repos: () => readonly RoutedRepo[]
): RpcClient {
  // Routed by the phone's ids, sent with the host's.
  return routeRpcClientCalls(sendHostRepoIds(client), (params) => {
    const repoId = selectedRepoId(params)
    return repoId === undefined
      ? undefined
      : taskRepoServer(repos().find((repo) => repo.id === repoId))
  })
}

function sendHostRepoIds(client: RpcClient): RpcClient {
  const sender: RpcClient = {
    ...routeRpcClientCalls(client, () => undefined),
    requestRoute: () => ({ client: sender }),
    sendRequest: (method, params, options) =>
      client.sendRequest(method, withHostRepoIds(params), options),
    subscribe: (method, params, onData, options) =>
      client.subscribe(method, withHostRepoIds(params), onData, options)
  }
  return sender
}

export function taskRepoClient(client: RpcClient, repo: RoutedRepo): RpcClient {
  const server = taskRepoServer(repo)
  return server ? scopeRpcClientToExecutionHost(client, server) : client
}
