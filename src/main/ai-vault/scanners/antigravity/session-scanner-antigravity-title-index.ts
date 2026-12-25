import { AsyncLocalStorage } from 'node:async_hooks'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { readLocalAntigravityHistory } from './session-scanner-antigravity-history'
import { antigravityMetadataTitles } from './session-scanner-antigravity-metadata'

// Bound cached title maps across local, custom, and WSL Antigravity homes.
const ANTIGRAVITY_METADATA_TITLE_CACHE_MAX = 32

type AntigravityMetadataTitleCacheEntry = {
  signature: string
  titles: Map<string, string>
}

const titleLookupScope = new AsyncLocalStorage<Map<string, Promise<Map<string, string>>>>()

export function withAntigravityMetadataTitles<T>(read: () => Promise<T>): Promise<T> {
  return titleLookupScope.run(new Map(), read)
}

const metadataTitleCache = new Map<string, Promise<AntigravityMetadataTitleCacheEntry>>()
const inFlightTitleReads = new InFlightPromiseDedupe<Map<string, string>>(
  0,
  ANTIGRAVITY_METADATA_TITLE_CACHE_MAX
)

export function readAntigravityMetadataTitles(
  metadataPath: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  if (signal?.aborted) {
    return Promise.resolve(new Map())
  }
  const scope = titleLookupScope.getStore()
  const existing = scope?.get(metadataPath)
  if (existing) {
    return existing
  }
  const pending = readAntigravityMetadataTitlesForPath(metadataPath, signal)
  scope?.set(metadataPath, pending)
  return pending
}

async function readAntigravityMetadataTitlesForPath(
  metadataPath: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  if (signal?.aborted) {
    return new Map()
  }
  let signature: string
  try {
    const stat = await wslGatedStat(metadataPath, 'scan', signal)
    if (!stat.isFile()) {
      return new Map()
    }
    signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch {
    return new Map()
  }

  const cachedTitles = await readCachedTitles(metadataPath, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  return inFlightTitleReads.run(stableInFlightKey([metadataPath, signature]), () =>
    loadTitles(metadataPath, signature, signal)
  )
}

async function loadTitles(
  metadataPath: string,
  signature: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const cachedTitles = await readCachedTitles(metadataPath, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  let transientError = false
  const pending = readLocalAntigravityHistory(metadataPath, signal, () => {
    transientError = true
  }).then(
    (content) => {
      if (transientError || signal?.aborted) {
        if (metadataTitleCache.get(metadataPath) === pending) {
          metadataTitleCache.delete(metadataPath)
        }
        return { signature, titles: new Map<string, string>() }
      }
      return { signature, titles: antigravityMetadataTitles(content) }
    },
    () => {
      if (metadataTitleCache.get(metadataPath) === pending) {
        metadataTitleCache.delete(metadataPath)
      }
      return { signature, titles: new Map<string, string>() }
    }
  )
  storeCacheEntry(metadataPath, pending)
  return (await pending).titles
}

async function readCachedTitles(
  metadataPath: string,
  signature: string
): Promise<Map<string, string> | undefined> {
  const cached = metadataTitleCache.get(metadataPath)
  if (!cached) {
    return undefined
  }
  const entry = await cached
  if (entry.signature !== signature) {
    return undefined
  }
  if (metadataTitleCache.get(metadataPath) === cached) {
    metadataTitleCache.delete(metadataPath)
    metadataTitleCache.set(metadataPath, cached)
  }
  return entry.titles
}

function storeCacheEntry(
  metadataPath: string,
  pending: Promise<AntigravityMetadataTitleCacheEntry>
): void {
  metadataTitleCache.delete(metadataPath)
  metadataTitleCache.set(metadataPath, pending)
  if (metadataTitleCache.size > ANTIGRAVITY_METADATA_TITLE_CACHE_MAX) {
    const oldest = metadataTitleCache.keys().next()
    if (!oldest.done) {
      metadataTitleCache.delete(oldest.value)
    }
  }
}
