import { useCallback, useEffect, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { getAgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/agent-session-option-catalog'
import type { CatalogModel } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { optionCatalogAgent } from '../../../../../../src/shared/agent-session/options/option-catalog-agent'
import { structuralValuesEqual } from '../../../../../../src/shared/collections/structural-value-equality'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import {
  catalogModelsFromModelDiscovery,
  mergeDiscoveredCatalogModels
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-discovered-catalog-models'
import { defineRpcOperation, runRpcOperation } from '../../../../transport/rpc/rpc-operation'

type DiscoveryClient = Parameters<typeof runRpcOperation>[0]
type CachedDiscovery = {
  models: CatalogModel[] | null
  fetchedAt: number
  failedAt?: number
}

const DISCOVERY_CACHE_TTL_MS = 60_000
const DISCOVERY_FAILURE_COOLDOWN_MS = 30_000
const DISCOVERY_CACHE_MAX_ENTRIES = 64

// Keyed by RpcClient so retired clients are garbage collected and subscribers receive refreshes safely under React Compiler.
const discoveryCacheByClient = new WeakMap<DiscoveryClient, Map<string, CachedDiscovery>>()
const inFlightByClient = new WeakMap<DiscoveryClient, Map<string, Promise<void>>>()
const listenersByClient = new WeakMap<DiscoveryClient, Map<string, Set<() => void>>>()

function readCachedDiscovery(client: DiscoveryClient, scope: string): CachedDiscovery | null {
  return discoveryCacheByClient.get(client)?.get(scope) ?? null
}

function notifyScopeListeners(client: DiscoveryClient, scope: string): void {
  const listeners = listenersByClient.get(client)?.get(scope)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribeCachedDiscovery(
  client: DiscoveryClient,
  scope: string,
  listener: () => void
): () => void {
  let byScope = listenersByClient.get(client)
  if (!byScope) {
    byScope = new Map()
    listenersByClient.set(client, byScope)
  }
  let listeners = byScope.get(scope)
  if (!listeners) {
    listeners = new Set()
    byScope.set(scope, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      byScope.delete(scope)
    }
  }
}

function writeCachedDiscovery(
  client: DiscoveryClient,
  scope: string,
  models: CatalogModel[]
): void {
  let cache = discoveryCacheByClient.get(client)
  if (!cache) {
    cache = new Map()
    discoveryCacheByClient.set(client, cache)
  }
  const previous = cache.get(scope)
  const unchanged =
    previous?.models !== null &&
    previous?.models !== undefined &&
    structuralValuesEqual(previous.models, models)
  const retained = unchanged ? previous.models! : models
  setBoundedScopeCacheEntry(
    cache,
    scope,
    { models: retained, fetchedAt: Date.now() },
    DISCOVERY_CACHE_MAX_ENTRIES
  )
  if (!unchanged) {
    notifyScopeListeners(client, scope)
  }
}

function recordDiscoveryFailure(client: DiscoveryClient, scope: string): void {
  let cache = discoveryCacheByClient.get(client)
  if (!cache) {
    cache = new Map()
    discoveryCacheByClient.set(client, cache)
  }
  const previous = cache.get(scope)
  // Keep any previously discovered list intact so a transient probe failure never drops the user's route.
  setBoundedScopeCacheEntry(
    cache,
    scope,
    {
      models: previous?.models ?? null,
      fetchedAt: previous?.fetchedAt ?? 0,
      failedAt: Date.now()
    },
    DISCOVERY_CACHE_MAX_ENTRIES
  )
}

function discoveryFresh(entry: CachedDiscovery | null, now: number): boolean {
  if (!entry) {
    return false
  }
  if (entry.failedAt !== undefined && now - entry.failedAt < DISCOVERY_FAILURE_COOLDOWN_MS) {
    return true
  }
  return entry.models !== null && now - entry.fetchedAt < DISCOVERY_CACHE_TTL_MS
}

function runSharedDiscovery(
  client: DiscoveryClient,
  scope: string,
  run: () => Promise<void>
): Promise<void> {
  let inFlight = inFlightByClient.get(client)
  if (!inFlight) {
    inFlight = new Map()
    inFlightByClient.set(client, inFlight)
  }
  const existing = inFlight.get(scope)
  if (existing) {
    return existing
  }
  const pending = run().finally(() => {
    if (inFlight.get(scope) === pending) {
      inFlight.delete(scope)
    }
  })
  inFlight.set(scope, pending)
  return pending
}

const discoveredModel = z.object({
  id: z.string().min(1),
  label: z.string(),
  description: z.string().optional(),
  thinkingLevels: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  supportsFastMode: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  contextWindowTokens: z.number().optional(),
  resolvedModel: z.string().optional()
})

const discoveryResult = z.union([
  z.object({
    success: z.literal(true),
    catalogOrigin: z.enum(['probe', 'spec']).optional(),
    models: z.array(discoveredModel)
  }),
  z.object({ success: z.literal(false) })
])

const discoverModels = defineRpcOperation({
  name: 'native-chat.configured-models',
  method: 'git.discoverCommitMessageModels',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: (raw: unknown) => {
    const parsed = discoveryResult.safeParse(raw)
    return {
      compatible: true as const,
      variant: 'configured-models' as const,
      value: parsed.success ? parsed.data : null,
      salvage: { droppedPaths: [], droppedCount: 0 }
    }
  }
})

async function fetchAndCacheDiscovery(args: {
  client: DiscoveryClient
  scope: string
  worktreeId: string
  discoveryAgent: string
  catalog: NonNullable<ReturnType<typeof getAgentSessionOptionCatalog>>
}): Promise<void> {
  const { client, scope, worktreeId, discoveryAgent, catalog } = args
  try {
    const discovery = await runRpcOperation(client, discoverModels, {
      worktree: `id:${worktreeId}`,
      agentId: discoveryAgent
    })
    const models = discovery ? catalogModelsFromModelDiscovery(discoveryAgent, discovery) : null
    if (models !== null) {
      writeCachedDiscovery(
        client,
        scope,
        mergeDiscoveredCatalogModels(discoveryAgent, catalog, models)
      )
    } else {
      recordDiscoveryFailure(client, scope)
    }
  } catch {
    // Discovery failure leaves the authoritative hook model and any prior cached list available.
    recordDiscoveryFailure(client, scope)
  }
}

/** The runtime resolves the workspace's execution host, including managed remote servers and folder workspaces. */
export function useMobileNativeChatModelDiscovery(args: {
  client: DiscoveryClient | null
  agent: string | null
  hostId: string
  worktreeId: string
  enabled: boolean
}): CatalogModel[] | null {
  const { client, agent, hostId, worktreeId, enabled } = args
  const discoveryAgent = agent ? optionCatalogAgent(agent) : null
  const scope = JSON.stringify([hostId, worktreeId, discoveryAgent])
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled && client ? subscribeCachedDiscovery(client, scope, listener) : () => {},
    [client, enabled, scope]
  )
  const getSnapshot = useCallback(
    () => (enabled && client ? (readCachedDiscovery(client, scope)?.models ?? null) : null),
    [client, enabled, scope]
  )
  const cachedModels = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    const catalog = discoveryAgent ? getAgentSessionOptionCatalog(discoveryAgent) : null
    if (!enabled || !client || !worktreeId || !discoveryAgent || !catalog) {
      return
    }
    if (discoveryFresh(readCachedDiscovery(client, scope), Date.now())) {
      return
    }
    void runSharedDiscovery(client, scope, () =>
      fetchAndCacheDiscovery({ client, scope, worktreeId, discoveryAgent, catalog })
    )
  }, [client, discoveryAgent, enabled, scope, worktreeId])
  return cachedModels
}
