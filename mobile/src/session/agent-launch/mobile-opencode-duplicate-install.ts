import { useEffect, useState } from 'react'
import * as z from 'zod'
import {
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'
import { hostConnectionEpoch } from '../../query/host-status-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const CACHE_TTL_MS = 30_000
const MAX_ENTRIES_PER_CLIENT = 32

export type MobileOpenCodeDuplicateTarget = {
  worktreeId?: string
  repoId?: string
}

type ClientCache = {
  epoch: string
  generation: number
  entries: Map<string, { value: OpenCodeDuplicateInstall; expiresAt: number }>
  inFlight: Map<string, Promise<OpenCodeDuplicateInstall>>
}

const clientCaches = new WeakMap<RpcClient, ClientCache>()
const invalidationListeners = new Set<() => void>()

const openCodeDuplicateInstallSchema = z.object({
  duplicate: z.boolean(),
  major: z.union([z.literal(1), z.literal(2), z.null()])
})

export const preflightOpenCodeDuplicateInstallRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'preflight.open-code-duplicate-install',
    method: 'preflight.openCodeDuplicateInstall',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('opencode-duplicate-install', openCodeDuplicateInstallSchema)
  })
)

function bothOpenCodeDetected(detected: readonly unknown[] | null | undefined): boolean {
  return Boolean(detected?.includes('opencode') && detected.includes('opencode2'))
}

function cacheForClient(client: RpcClient): ClientCache {
  const epoch = hostConnectionEpoch(client)
  let cache = clientCaches.get(client)
  if (!cache || cache.epoch !== epoch) {
    cache = {
      epoch,
      generation: 0,
      entries: new Map(),
      inFlight: new Map()
    }
    clientCaches.set(client, cache)
  }
  return cache
}

function cacheKeyFor(target?: MobileOpenCodeDuplicateTarget): string {
  return `${target?.worktreeId ?? ''}\0${target?.repoId ?? ''}`
}

function rpcParamsFor(
  target?: MobileOpenCodeDuplicateTarget
): { worktreeId?: string; repoId?: string } | undefined {
  const params: { worktreeId?: string; repoId?: string } = {}
  if (target?.worktreeId) {
    params.worktreeId = target.worktreeId
  }
  if (target?.repoId) {
    params.repoId = target.repoId
  }
  return Object.keys(params).length > 0 ? params : undefined
}

function readCached(client: RpcClient, key: string): OpenCodeDuplicateInstall | null {
  const cache = cacheForClient(client)
  const entry = cache.entries.get(key)
  if (!entry) {
    return null
  }
  if (entry.expiresAt <= Date.now()) {
    cache.entries.delete(key)
    return null
  }
  return entry.value
}

function storeCached(cache: ClientCache, key: string, value: OpenCodeDuplicateInstall): void {
  const now = Date.now()
  for (const [entryKey, entry] of cache.entries) {
    if (entry.expiresAt <= now) {
      cache.entries.delete(entryKey)
    }
  }
  if (cache.entries.size >= MAX_ENTRIES_PER_CLIENT) {
    const oldestKey = cache.entries.keys().next().value
    if (oldestKey !== undefined) {
      cache.entries.delete(oldestKey)
    }
  }
  cache.entries.set(key, { value, expiresAt: now + CACHE_TTL_MS })
}

export function invalidateMobileOpenCodeDuplicateInstall(
  client: RpcClient,
  target?: MobileOpenCodeDuplicateTarget | string
): void {
  const cache = clientCaches.get(client)
  if (!cache) {
    return
  }
  cache.generation += 1
  if (target !== undefined) {
    const key = cacheKeyFor(typeof target === 'string' ? { worktreeId: target } : target)
    cache.entries.delete(key)
    cache.inFlight.delete(key)
  } else {
    cache.entries.clear()
    cache.inFlight.clear()
  }
  for (const listener of invalidationListeners) {
    listener()
  }
}

async function fetchDuplicateForClient(
  client: RpcClient,
  target?: MobileOpenCodeDuplicateTarget
): Promise<OpenCodeDuplicateInstall> {
  const key = cacheKeyFor(target)
  const cached = readCached(client, key)
  if (cached) {
    return cached
  }
  const cache = cacheForClient(client)
  const existing = cache.inFlight.get(key)
  if (existing) {
    return existing
  }
  const generationAtStart = cache.generation
  const pending = (async (): Promise<OpenCodeDuplicateInstall> => {
    try {
      const reply = await preflightOpenCodeDuplicateInstallRead.request(
        client,
        rpcParamsFor(target)
      )
      if (!reply.ok) {
        return OPENCODE_INSTALL_NOT_DUPLICATE
      }
      const value = preflightOpenCodeDuplicateInstallRead.interpret(reply)
      const normalized = value.duplicate ? value : OPENCODE_INSTALL_NOT_DUPLICATE
      if (cache.generation === generationAtStart) {
        storeCached(cache, key, normalized)
      }
      return normalized
    } catch {
      return OPENCODE_INSTALL_NOT_DUPLICATE
    }
  })().finally(() => {
    if (cache.inFlight.get(key) === pending) {
      cache.inFlight.delete(key)
    }
  })
  cache.inFlight.set(key, pending)
  return pending
}

/** Older hosts and SSH targets keep both OpenCode rows. */
export async function readMobileOpenCodeDuplicateInstall(
  client: RpcClient,
  detected: readonly unknown[] | null | undefined,
  params?: MobileOpenCodeDuplicateTarget,
  remote = false
): Promise<OpenCodeDuplicateInstall> {
  if (remote || !bothOpenCodeDetected(detected)) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  return fetchDuplicateForClient(client, params)
}

export function useMobileOpenCodeDuplicateInstall(
  client: RpcClient | null,
  detected: readonly unknown[] | null | undefined,
  target?: string | MobileOpenCodeDuplicateTarget,
  enabled = true
): OpenCodeDuplicateInstall {
  const worktreeId = typeof target === 'string' ? target : target?.worktreeId
  const repoId = typeof target === 'string' ? undefined : target?.repoId
  const both = enabled && Boolean(client) && bothOpenCodeDetected(detected)
  const key = cacheKeyFor({ worktreeId, repoId })
  const [revision, setRevision] = useState(0)
  const [resolvedState, setResolvedState] = useState<{
    client: RpcClient | null
    key: string
    value: OpenCodeDuplicateInstall
  }>(() => ({
    client,
    key,
    value: (both && client ? readCached(client, key) : null) ?? OPENCODE_INSTALL_NOT_DUPLICATE
  }))

  useEffect(() => {
    if (!both || !client) {
      return
    }
    const onInvalidate = () => setRevision((count) => count + 1)
    invalidationListeners.add(onInvalidate)
    return () => {
      invalidationListeners.delete(onInvalidate)
    }
  }, [both, client])

  useEffect(() => {
    if (!both || !client) {
      return
    }
    const cached = readCached(client, key)
    if (cached) {
      setResolvedState((current) =>
        current.client === client && current.key === key && current.value === cached
          ? current
          : { client, key, value: cached }
      )
      return
    }
    let cancelled = false
    void fetchDuplicateForClient(client, { worktreeId, repoId }).then((next) => {
      if (!cancelled) {
        setResolvedState({ client, key, value: next })
      }
    })
    return () => {
      cancelled = true
    }
  }, [both, client, key, worktreeId, repoId, revision])

  if (!both || !client) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const cached = readCached(client, key)
  if (cached) {
    return cached
  }
  return resolvedState.client === client && resolvedState.key === key
    ? resolvedState.value
    : OPENCODE_INSTALL_NOT_DUPLICATE
}
