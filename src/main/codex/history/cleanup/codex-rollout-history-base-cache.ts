import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

const CACHE_CHECKPOINT_MS = 30_000
const CACHE_SCHEMA_VERSION = 3

export type CachedRolloutLinks = {
  base: string | null
  attachedTo: string | null
}

/** Each rollout's settled fork/attached links, kept across sweeps in Orca's data folder. */
export type CodexRolloutHistoryBaseCache = {
  get(rolloutId: string): CachedRolloutLinks | undefined
  set(rolloutId: string, base: string | null, attachedTo: string | null): Promise<void>
  delete(rolloutId: string): void
  /** Drops every rollout not in `kept`. */
  prune(kept: ReadonlySet<string>): void
  save(): Promise<void>
}

function parseCachedEntry(entry: unknown): [string, CachedRolloutLinks] | null {
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') {
    return null
  }
  const base = entry[1]
  if (base !== null && typeof base !== 'string') {
    return null
  }
  const attachedTo = entry.length >= 3 ? entry[2] : null
  if (attachedTo !== null && typeof attachedTo !== 'string') {
    return null
  }
  return [entry[0], { base, attachedTo }]
}

export async function loadCodexRolloutHistoryBaseCache(
  cachePath: string
): Promise<CodexRolloutHistoryBaseCache> {
  const entries = new Map<string, CachedRolloutLinks>()
  try {
    const parsed = asRecord(JSON.parse(await readFile(cachePath, 'utf-8')))
    // Ignore older cache schemas (e.g. v2 without `attachedTo`) so one rescan populates all links.
    if (parsed?.version === CACHE_SCHEMA_VERSION && Array.isArray(parsed.bases)) {
      for (const raw of parsed.bases) {
        const entry = parseCachedEntry(raw)
        if (entry) {
          entries.set(entry[0], entry[1])
        }
      }
    }
  } catch {
    // Missing or corrupt cache starts fresh without blocking cleanup.
  }
  let dirty = false
  let savedAt = Date.now()

  const save = async (): Promise<void> => {
    if (!dirty) {
      return
    }
    dirty = false
    savedAt = Date.now()
    const tmpPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(cachePath), { recursive: true })
      const serialized = [...entries.entries()].map(([id, { base, attachedTo }]) =>
        attachedTo === null ? [id, base] : [id, base, attachedTo]
      )
      await writeFile(
        tmpPath,
        JSON.stringify({ version: CACHE_SCHEMA_VERSION, bases: serialized }),
        'utf-8'
      )
      await rename(tmpPath, cachePath)
    } catch (error) {
      dirty = true
      await rm(tmpPath, { force: true }).catch(() => undefined)
      console.warn('[workspace-cleanup] Could not save the Codex fork scan:', error)
    }
  }

  return {
    get: (rolloutId) => entries.get(rolloutId),
    set: async (rolloutId, base, attachedTo) => {
      entries.set(rolloutId, { base, attachedTo })
      dirty = true
      if (Date.now() - savedAt >= CACHE_CHECKPOINT_MS) {
        await save()
      }
    },
    delete: (rolloutId) => {
      dirty = entries.delete(rolloutId) || dirty
    },
    prune: (kept) => {
      for (const rolloutId of entries.keys()) {
        if (!kept.has(rolloutId)) {
          entries.delete(rolloutId)
          dirty = true
        }
      }
    },
    save
  }
}
