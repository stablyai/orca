import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { GITHUB_REPO_CONCURRENCY } from './mobile-tasks-options'

type GitHubSlotLimiter = { running: number; queue: (() => void)[] }

// Cap concurrent GitHub list RPCs per client at GITHUB_REPO_CONCURRENCY across concurrent streams and tabs.
const githubClientLimiters = new WeakMap<RpcClient, GitHubSlotLimiter>()
const batchUnsupportedHostsByClient = new WeakMap<RpcClient, Set<string>>()
const resetSubscribedClients = new WeakSet<RpcClient>()
const freshListsUntil = new WeakMap<RpcClient, number>()
// How long a host answers a repeated GitHub search from its own cache.
const HOST_SEARCH_CACHE_MS = 120_000

/** Reads GitHub lists past the host's cache until every answer older than now has expired. */
export function readGitHubListsFresh(client: RpcClient): void {
  freshListsUntil.set(client, Date.now() + HOST_SEARCH_CACHE_MS)
}

export function gitHubListCacheParams(client: RpcClient): { noCache?: true } {
  return Date.now() < (freshListsUntil.get(client) ?? 0) ? { noCache: true } : {}
}

function ensureDisconnectReset(client: RpcClient): void {
  if (resetSubscribedClients.has(client)) {
    return
  }
  resetSubscribedClients.add(client)
  client.onStateChange((state) => {
    if (state !== 'connected') {
      githubClientLimiters.delete(client)
      batchUnsupportedHostsByClient.delete(client)
    }
  })
}

export function withGitHubClientSlot<T>(client: RpcClient, run: () => Promise<T>): Promise<T> {
  ensureDisconnectReset(client)
  const limiter = githubClientLimiters.get(client) ?? { running: 0, queue: [] }
  githubClientLimiters.set(client, limiter)
  const slot =
    limiter.running < GITHUB_REPO_CONCURRENCY
      ? Promise.resolve((limiter.running += 1))
      : new Promise<void>((resolve) => {
          limiter.queue.push(() => {
            limiter.running += 1
            resolve()
          })
        })
  return slot.then(async () => {
    try {
      return await run()
    } finally {
      limiter.running -= 1
      limiter.queue.shift()?.()
    }
  })
}

export const repoBatchHostKey = (repo: RepoSummary): string =>
  repo.executionHostId ?? repo.connectionId ?? 'local'

export function isGitHubBatchUnsupported(client: RpcClient, hostKey: string): boolean {
  return batchUnsupportedHostsByClient.get(client)?.has(hostKey) === true
}

export function markGitHubBatchUnsupported(client: RpcClient, hostKey: string): void {
  ensureDisconnectReset(client)
  const unsupported = batchUnsupportedHostsByClient.get(client) ?? new Set<string>()
  unsupported.add(hostKey)
  batchUnsupportedHostsByClient.set(client, unsupported)
}
