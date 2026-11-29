import { join } from 'node:path'
import { KeyedJsonRowCache, type KeyedJsonRow } from '../../sqlite/row-cache/keyed-json-row-cache'
import { nextRetryDelayMs } from '../../sqlite/row-cache/row-cache-failure'
import {
  agentModelCatalogEntry,
  serializedAgentModelCatalogListing,
  type AgentModelCatalogEntry
} from './agent-model-catalog-entry'
import { configuredDeclarationModels } from './agent-model-catalog-models'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import {
  asRecord,
  parsePersistedConfigured,
  parsePersistedListing
} from './agent-model-catalog-persistence-codec'
import { isStructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

// Older catalogs lack serviceTiers and cannot safely construct Fast requests.
const SCHEMA_VERSION = 3
const SAVE_COALESCE_MS = 500
const MAX_RETRY_DELAY_MS = 60_000

export type AgentModelCatalogPersistence = {
  load: () => Promise<AgentModelCatalogEntry[]>
  /** Coalesce saves; failures leave the in-memory store authoritative. */
  save: (
    snapshot: () => readonly AgentModelCatalogEntry[],
    changedEntries?: readonly AgentModelCatalogEntry[]
  ) => void
  /** Flush at quit because the delayed-save timer is unref'd. */
  flush: () => Promise<void>
}

/** Reject incompatible rows rather than trusting persisted schema shapes. */
function parseEntry(
  value: unknown,
  pool: AgentModelCatalogInternPool
): AgentModelCatalogEntry | null {
  const row = asRecord(value)
  if (!row || !isStructuredAgentId(row.agent) || typeof row.fingerprint !== 'string') {
    return null
  }
  const inputStamp = typeof row.inputStamp === 'string' ? row.inputStamp : undefined
  const unavailable = row.unavailable === true ? true : undefined
  const configured = parsePersistedConfigured(row.configured)
  const independent = row.agent === 'claude' || row.agent === 'codex'
  const rawDiscovered = parsePersistedListing(row.discovered, pool)
  const discovered = independent
    ? (rawDiscovered ?? parsePersistedListing(row.live, pool))
    : rawDiscovered
  const restoredConfigured = independent && discovered?.complete !== true ? null : configured
  const restoredDiscovered =
    independent && discovered && restoredConfigured
      ? {
          ...discovered,
          models: configuredDeclarationModels(discovered.models, restoredConfigured)
        }
      : discovered
  const entry = agentModelCatalogEntry(
    row.agent,
    row.fingerprint,
    restoredDiscovered,
    independent ? null : parsePersistedListing(row.live, pool),
    restoredConfigured,
    inputStamp,
    unavailable
  )
  return entry ? { ...entry, models: pool.internModelList(entry.models) } : null
}

// Persist source listings/default facts; derive the merged view on load.
function persistedEntry(entry: AgentModelCatalogEntry): unknown {
  return {
    agent: entry.agent,
    fingerprint: entry.fingerprint,
    discovered: serializedAgentModelCatalogListing(entry.discovered),
    live: serializedAgentModelCatalogListing(entry.live),
    ...(entry.configured ? { configured: entry.configured } : {}),
    ...(entry.inputStamp !== undefined ? { inputStamp: entry.inputStamp } : {}),
    ...(entry.unavailable ? { unavailable: true } : {})
  }
}

function catalogRowKey(entry: Pick<AgentModelCatalogEntry, 'agent' | 'fingerprint'>): string {
  return `${entry.agent}\u0000${entry.fingerprint}`
}

function catalogRow(entry: AgentModelCatalogEntry): KeyedJsonRow {
  return { key: catalogRowKey(entry), json: JSON.stringify(persistedEntry(entry)) }
}

/** Entries of an older build's file; bytes it cannot use (corrupt, other version) reject it. */
function legacyEntries(text: string): AgentModelCatalogEntry[] | null {
  const root = asRecord(JSON.parse(text))
  if (!root || root.version !== SCHEMA_VERSION || !Array.isArray(root.entries)) {
    return null
  }
  const pool = new AgentModelCatalogInternPool()
  return root.entries
    .map((value) => parseEntry(value, pool))
    .filter((entry): entry is AgentModelCatalogEntry => entry !== null)
}

/** One row per catalog entry, so a save writes only the entries whose listing changed. */
export function createAgentModelCatalogFilePersistence(
  directory: string
): AgentModelCatalogPersistence {
  // Stored state or an older build's file could not be read: this session saves nothing,
  // leaving both for the next start. Rediscovery refills memory meanwhile.
  let cold = false
  const cache = new KeyedJsonRowCache(join(directory, 'agent-model-catalog.db'), {
    schemaVersion: SCHEMA_VERSION,
    // Earlier builds rewrote this whole file (megabytes) per change; it is imported once, then removed.
    legacyPath: join(directory, 'agent-model-catalog.json')
  })
  let pending: (() => readonly AgentModelCatalogEntry[]) | null = null
  let pendingDirtyKeys: Set<string> | 'full' | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let retryDelayMs = SAVE_COALESCE_MS

  const schedule = (delayMs: number): void => {
    timer ??= setTimeout(flush, delayMs)
    timer.unref?.()
  }

  const flush = (): Promise<void> => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const snapshot = pending
    const dirty = pendingDirtyKeys
    pending = null
    pendingDirtyKeys = null
    if (snapshot && !cold) {
      try {
        const entries = snapshot()
        if (dirty && dirty !== 'full' && dirty.size > 0) {
          const changes = new Map<string, string | null>()
          for (const key of dirty) {
            changes.set(key, null)
          }
          for (const entry of entries) {
            const key = catalogRowKey(entry)
            if (dirty.has(key)) {
              changes.set(key, JSON.stringify(persistedEntry(entry)))
            }
          }
          cache.patch(changes, () => entries.map(catalogRow), { reinsertKeys: dirty })
        } else {
          cache.write(entries.map(catalogRow))
        }
        retryDelayMs = SAVE_COALESCE_MS
      } catch {
        // Optional bookkeeping (a lock elsewhere, a full disk): memory stays authoritative and
        // the latest snapshot is retried later unless a newer save replaces it.
        pending ??= snapshot
        if (dirty === 'full' || pendingDirtyKeys === 'full') {
          pendingDirtyKeys = 'full'
        } else if (dirty) {
          pendingDirtyKeys ??= new Set()
          for (const key of dirty) {
            pendingDirtyKeys.add(key)
          }
        }
        retryDelayMs = nextRetryDelayMs(retryDelayMs, {
          minMs: SAVE_COALESCE_MS,
          maxMs: MAX_RETRY_DELAY_MS
        })
        schedule(retryDelayMs)
      }
    }
    return Promise.resolve()
  }

  return {
    async load() {
      const pool = new AgentModelCatalogInternPool()
      const entries: AgentModelCatalogEntry[] = []
      const loaded = cache.loadStreamed(legacyEntries, ({ json }) => {
        try {
          const entry = parseEntry(JSON.parse(json), pool)
          if (entry) {
            entries.push(entry)
          }
        } catch {
          // Ignore malformed persisted rows just like parseKeyedJsonRows.
        }
      })
      if (loaded.kind === 'unavailable') {
        cold = true
        return loaded.legacy ?? []
      }
      if (loaded.kind === 'rows') {
        return loaded.rebuilt ? [] : entries
      }
      try {
        // An older build's file is newer than the rows: save it now, which removes the file.
        cache.write(loaded.value.map(catalogRow), { importReceipt: loaded.receipt })
      } catch {
        cold = true
      }
      return loaded.value
    },
    save(snapshot, changedEntries) {
      pending = snapshot
      if (!changedEntries) {
        pendingDirtyKeys = 'full'
      } else if (pendingDirtyKeys !== 'full') {
        pendingDirtyKeys ??= new Set()
        for (const entry of changedEntries) {
          pendingDirtyKeys.add(catalogRowKey(entry))
        }
      }
      schedule(SAVE_COALESCE_MS)
    },
    flush
  }
}
