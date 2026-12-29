import { join } from 'node:path'
import {
  githubCacheWriterRetired,
  writeKeyedRowCacheOffMain
} from '../../persistence/loading-store/github-cache/github-cache-writer-client'
import { KeyedJsonRowCache } from '../../sqlite/row-cache/keyed-json-row-cache'
import { nextRetryDelayMs } from '../../sqlite/row-cache/row-cache-failure'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import {
  catalogRowKey,
  decodeCatalogRowJson,
  encodeCatalogRow,
  needsCatalogRowCompression,
  parseCatalogEntry,
  parseLegacyCatalogEntries
} from './agent-model-catalog-row-codec'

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

/** One row per catalog entry, so a save writes only the entries whose listing changed. */
export function createAgentModelCatalogFilePersistence(
  directory: string
): AgentModelCatalogPersistence & { close: () => Promise<void> } {
  // Stored state or an older build's file could not be read: this session saves nothing,
  // leaving both for the next start. Rediscovery refills memory meanwhile.
  let cold = false
  const legacyPath = join(directory, 'agent-model-catalog.json')
  const cache = new KeyedJsonRowCache(join(directory, 'agent-model-catalog.db'), {
    schemaVersion: SCHEMA_VERSION,
    // Earlier builds rewrote this whole file (megabytes) per change; it is imported once, then removed.
    legacyPath
  })
  const target = { path: cache.path, schemaVersion: SCHEMA_VERSION, legacyPath }
  let pending: (() => readonly AgentModelCatalogEntry[]) | null = null
  let pendingDirtyKeys: Set<string> | 'full' | null = null
  let needsFullRewrite = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let loadInFlight: Promise<AgentModelCatalogEntry[]> | null = null
  let flushInFlight: Promise<void> | null = null
  let retryDelayMs = SAVE_COALESCE_MS

  const writeAll = async (entries: readonly AgentModelCatalogEntry[], importReceipt?: string) =>
    writeKeyedRowCacheOffMain({
      ...target,
      rows: await Promise.all(entries.map(encodeCatalogRow)),
      importReceipt
    })

  const schedule = (delayMs: number): void => {
    timer ??= setTimeout(() => void flush(), delayMs)
    timer.unref?.()
  }

  const runFlush = async (): Promise<void> => {
    while (pending && !cold) {
      cancelScheduledFlush()
      const snapshot = pending
      let dirty = needsFullRewrite ? 'full' : pendingDirtyKeys
      needsFullRewrite = false
      pending = null
      pendingDirtyKeys = null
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
              changes.set(key, (await encodeCatalogRow(entry)).json)
            }
          }
          const result = await writeKeyedRowCacheOffMain({
            ...target,
            changes: [...changes],
            reinsertKeys: [...dirty]
          })
          if (result === 'needs-full-rows') {
            dirty = 'full'
            await writeAll(snapshot())
          }
        } else {
          await writeAll(entries)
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
        return
      }
    }
  }

  const cancelScheduledFlush = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = async (): Promise<void> => {
    cancelScheduledFlush()
    while (loadInFlight) {
      await loadInFlight.catch(() => {})
      cancelScheduledFlush()
    }
    while (flushInFlight || (pending && !cold)) {
      if (!flushInFlight) {
        flushInFlight = runFlush().finally(() => {
          flushInFlight = null
        })
      }
      await flushInFlight
      if (timer !== null) {
        return
      }
    }
  }

  return {
    load() {
      const run = (async () => {
        const pool = new AgentModelCatalogInternPool()
        const rawRows: string[] = []
        const loaded = cache.loadStreamed(
          (raw) => parseLegacyCatalogEntries(raw, SCHEMA_VERSION),
          ({ json }) => {
            rawRows.push(json)
          }
        )
        if (loaded.kind === 'unavailable') {
          cold = true
          return loaded.legacy ?? []
        }
        if (loaded.kind === 'rows') {
          if (loaded.rebuilt) {
            return []
          }
          const entries: AgentModelCatalogEntry[] = []
          for (const raw of rawRows) {
            if (needsCatalogRowCompression(raw)) {
              needsFullRewrite = true
            }
            try {
              const entry = parseCatalogEntry(JSON.parse(await decodeCatalogRowJson(raw)), pool)
              if (entry) {
                entries.push(entry)
              }
            } catch {
              // Ignore malformed persisted rows just like parseKeyedJsonRows.
            }
          }
          return entries
        }
        try {
          // An older build's file is newer than the rows: save it now, which removes the file.
          await writeAll(loaded.value, loaded.receipt)
        } catch {
          cold = true
        }
        return loaded.value
      })().finally(() => {
        if (loadInFlight === run) {
          loadInFlight = null
        }
      })
      loadInFlight = run
      return run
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
    flush,
    /** Saves what is pending once and waits for any retiring writer to release the database. */
    async close() {
      await flush()
      cancelScheduledFlush()
      await githubCacheWriterRetired()
    }
  }
}
