import { useCallback, useEffect, useSyncExternalStore } from 'react'
import * as z from 'zod'
import { getAgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/agent-session-option-catalog'
import type { CatalogModel } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { optionCatalogAgent } from '../../../../../../src/shared/agent-session/options/option-catalog-agent'
import { structuralValuesEqual } from '../../../../../../src/shared/collections/structural-value-equality'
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

type ClientDiscoveryStore = {
  cache: Map<string, CachedDiscovery>
  inFlight: Map<string, Promise<void>>
  listeners: Map<string, Set<() => void>>
}

// Keyed by RpcClient so retired clients are garbage collected and subscribers receive refreshes safely under React Compiler.
const storeByClient = new WeakMap<DiscoveryClient, ClientDiscoveryStore>()

function storeForClient(client: DiscoveryClient): ClientDiscoveryStore {
  let store = storeByClient.get(client)
  if (!store) {
    store = { cache: new Map(), inFlight: new Map(), listeners: new Map() }
    storeByClient.set(client, store)
  }
  return store
}

const readCachedDiscovery = (client: DiscoveryClient, scope: string): CachedDiscovery | null =>
  storeByClient.get(client)?.cache.get(scope) ?? null

const notifyScopeListeners = (store: ClientDiscoveryStore, scope: string): void => {
  store.listeners.get(scope)?.forEach((listener) => listener())
}

const discoveryFresh = (entry: CachedDiscovery | null, now: number): boolean =>
  entry !== null &&
  ((entry.failedAt !== undefined && now - entry.failedAt < DISCOVERY_FAILURE_COOLDOWN_MS) ||
    (entry.models !== null && now - entry.fetchedAt < DISCOVERY_CACHE_TTL_MS))

function subscribeCachedDiscovery(
  client: DiscoveryClient,
  scope: string,
  listener: () => void
): () => void {
  const { listeners: byScope } = storeForClient(client)
  const listeners = byScope.get(scope) ?? new Set<() => void>()
  byScope.set(scope, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      byScope.delete(scope)
    }
  }
}

function setBoundedDiscoveryEntry(
  store: ClientDiscoveryStore,
  scope: string,
  entry: CachedDiscovery
): void {
  store.cache.delete(scope)
  store.cache.set(scope, entry)
  while (store.cache.size > DISCOVERY_CACHE_MAX_ENTRIES) {
    const oldest = store.cache.keys().next().value
    if (oldest === undefined) {
      break
    }
    store.cache.delete(oldest)
    notifyScopeListeners(store, oldest)
  }
}

function writeCachedDiscovery(
  client: DiscoveryClient,
  scope: string,
  models: CatalogModel[]
): void {
  const store = storeForClient(client)
  const previous = store.cache.get(scope)?.models ?? null
  const unchanged = previous !== null && structuralValuesEqual(previous, models)
  setBoundedDiscoveryEntry(store, scope, {
    models: unchanged ? previous : models,
    fetchedAt: Date.now()
  })
  if (!unchanged) {
    notifyScopeListeners(store, scope)
  }
}

function recordDiscoveryFailure(client: DiscoveryClient, scope: string): void {
  const store = storeForClient(client)
  const previous = store.cache.get(scope)
  // Keep any previously discovered list intact so a transient probe failure never drops the user's route.
  setBoundedDiscoveryEntry(store, scope, {
    models: previous?.models ?? null,
    fetchedAt: previous?.fetchedAt ?? 0,
    failedAt: Date.now()
  })
}

function runSharedDiscovery(
  client: DiscoveryClient,
  scope: string,
  run: () => Promise<void>
): Promise<void> {
  const { inFlight } = storeForClient(client)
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
  resolvedModel: z.string().optional(),
  hidden: z.boolean().optional()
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
  eager: boolean
  /** A listed scope waits for the turn to end before asking the host again. */
  isWorking?: boolean
}): { models: CatalogModel[] | null; demand: () => void } {
  const { client, agent, hostId, worktreeId, enabled, eager } = args
  const isWorking = args.isWorking === true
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
  const demand = useCallback(() => {
    const catalog = discoveryAgent ? getAgentSessionOptionCatalog(discoveryAgent) : null
    if (!enabled || !client || !worktreeId || !discoveryAgent || !catalog) {
      return
    }
    const cached = readCachedDiscovery(client, scope)
    if (discoveryFresh(cached, Date.now()) || (isWorking && cached?.models)) {
      return
    }
    void runSharedDiscovery(client, scope, () =>
      fetchAndCacheDiscovery({ client, scope, worktreeId, discoveryAgent, catalog })
    )
  }, [client, discoveryAgent, enabled, isWorking, scope, worktreeId])
  useEffect(() => {
    if (eager) {
      demand()
    }
  }, [demand, eager])
  return { models: cachedModels, demand }
}
