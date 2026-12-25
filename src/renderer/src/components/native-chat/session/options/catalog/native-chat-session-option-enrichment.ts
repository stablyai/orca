import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  getAgentSessionOptionCatalog,
  mergeDiscoveredAuthoritativeModels
} from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing,
  scopesListedModelsByWorkspace
} from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { CatalogModel } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { structuralValuesEqual } from '../../../../../../../shared/collections/structural-value-equality'
import { mergeDiscoveredCatalogModels } from '../../../../../../../shared/native-chat/input/session-options/native-chat-discovered-catalog-models'
import type {
  CancelNativeChatModelDiscovery,
  NativeChatModelDiscoveryCallbacks
} from './native-chat-session-option-discovery'

type CatalogEnrichmentEntry = {
  state: 'idle' | 'pending' | 'settled'
  settledAt: number | null
  models: CatalogModel[] | null
  listeners: Set<(models: CatalogModel[]) => void>
  cancel: CancelNativeChatModelDiscovery | null
  activeRun: object | null
}

const enrichmentByAgentHost = new Map<string, CatalogEnrichmentEntry>()
export const NATIVE_CHAT_MODEL_ENRICHMENT_MAX_ENTRIES = 256

function retainEnrichmentEntry(key: string, entry: CatalogEnrichmentEntry): void {
  enrichmentByAgentHost.delete(key)
  enrichmentByAgentHost.set(key, entry)
  while (enrichmentByAgentHost.size > NATIVE_CHAT_MODEL_ENRICHMENT_MAX_ENTRIES) {
    const evictable = [...enrichmentByAgentHost].find(
      ([, candidate]) => candidate.listeners.size === 0 && candidate.state !== 'pending'
    )
    if (!evictable) {
      return
    }
    enrichmentByAgentHost.delete(evictable[0])
  }
}

/** Workspaces on a host share one list, unless the agent scopes its models per workspace. */
export function nativeChatModelListKey(
  agent: AgentType,
  hostKey: string,
  worktreeId: string | null | undefined
): string {
  return scopesListedModelsByWorkspace(agent) && worktreeId
    ? JSON.stringify([hostKey, worktreeId])
    : hostKey
}

function enrichmentKey(agent: AgentType, hostKey: string): string {
  return JSON.stringify([agent, hostKey])
}

function shouldRefreshSettledEntry(
  args: { agent: AgentType; usesHostCatalog?: boolean; refreshOnDemand?: boolean },
  entry: CatalogEnrichmentEntry,
  now: number
): boolean {
  // The user can edit the workspace's config at any time; the host still caches the listing itself.
  if (scopesListedModelsByWorkspace(args.agent)) {
    return args.refreshOnDemand === true
  }
  // Only expiring local host-catalog agents re-read after settling; SSH/WSL and non-expiring agents stay settled.
  if (args.usesHostCatalog !== true || !expiresAgentModelListing(args.agent)) {
    return false
  }
  if (args.refreshOnDemand === true || entry.settledAt === null) {
    return true
  }
  const age = now - entry.settledAt
  return age < 0 || age >= EXPIRING_AGENT_MODEL_LISTING_TTL_MS
}

export function readNativeChatEnrichedModels(
  agent: AgentType,
  hostKey: string
): CatalogModel[] | null {
  const models = enrichmentByAgentHost.get(enrichmentKey(agent, hostKey))?.models
  return models ? [...models] : null
}

export function subscribeNativeChatEnrichedModels(
  agent: AgentType,
  hostKey: string,
  listener: (models: CatalogModel[]) => void
): () => void {
  const key = enrichmentKey(agent, hostKey)
  const entry = enrichmentByAgentHost.get(key) ?? {
    state: 'idle' as const,
    settledAt: null,
    models: null,
    listeners: new Set<(models: CatalogModel[]) => void>(),
    cancel: null,
    activeRun: null
  }
  entry.listeners.add(listener)
  retainEnrichmentEntry(key, entry)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0 && entry.state === 'pending' && entry.cancel?.() === true) {
      entry.activeRun = null
      entry.cancel = null
      entry.state = entry.models ? 'settled' : 'idle'
      retainEnrichmentEntry(key, entry)
    }
  }
}

export function ensureNativeChatModelEnrichment(args: {
  agent: AgentType
  hostKey: string
  usesHostCatalog?: boolean
  refreshOnDemand?: boolean
  discover: (callbacks: NativeChatModelDiscoveryCallbacks) => CancelNativeChatModelDiscovery
}): void {
  const catalog = getAgentSessionOptionCatalog(args.agent)
  if (!catalog || (!catalog.listModels && args.usesHostCatalog !== true)) {
    return
  }
  const key = enrichmentKey(args.agent, args.hostKey)
  const existing = enrichmentByAgentHost.get(key)
  if (existing?.state === 'pending') {
    return
  }
  if (existing?.state === 'settled' && !shouldRefreshSettledEntry(args, existing, Date.now())) {
    return
  }
  const entry: CatalogEnrichmentEntry = existing ?? {
    state: 'idle',
    settledAt: null,
    models: null,
    listeners: new Set(),
    cancel: null,
    activeRun: null
  }
  const run = {}
  entry.state = 'pending'
  entry.activeRun = run
  retainEnrichmentEntry(key, entry)

  // Render and launch from the seed while background discovery (or host catalog refresh) runs.
  let cancel: CancelNativeChatModelDiscovery | null = null
  try {
    cancel = args.discover({
      onModels: (discovered, host) => {
        if (entry.activeRun !== run || discovered.length === 0) {
          return
        }
        // A partial listing must not displace the previous choices if the waiting read fails.
        const codexProbe = args.agent === 'codex' && host?.origin === 'probe'
        if (codexProbe && host.listingInProgress && entry.models) {
          return
        }
        const merged =
          codexProbe && !host.listingInProgress
            ? mergeDiscoveredAuthoritativeModels(catalog.models, discovered)
            : mergeDiscoveredCatalogModels(args.agent, catalog, discovered)
        if (entry.models && structuralValuesEqual(entry.models, merged)) {
          return
        }
        entry.models = merged
        retainEnrichmentEntry(key, entry)
        for (const listener of entry.listeners) {
          listener([...merged])
        }
      },
      onSettled: () => {
        if (entry.activeRun !== run) {
          return
        }
        entry.activeRun = null
        entry.cancel = null
        entry.state = 'settled'
        entry.settledAt = Date.now()
        retainEnrichmentEntry(key, entry)
      }
    })
  } catch {
    if (entry.activeRun === run) {
      entry.activeRun = null
      entry.cancel = null
      entry.state = 'settled'
      entry.settledAt = Date.now()
      retainEnrichmentEntry(key, entry)
    }
    return
  }
  if (entry.activeRun === run) {
    entry.cancel = cancel
  }
}

export function resetNativeChatModelEnrichmentForTests(): void {
  for (const entry of enrichmentByAgentHost.values()) {
    entry.activeRun = null
    const cancel = entry.cancel
    entry.cancel = null
    cancel?.()
  }
  enrichmentByAgentHost.clear()
}
