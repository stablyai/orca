import { AsyncLocalStorage } from 'node:async_hooks'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '#shared/concurrency/in-flight-promise-dedupe'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isDeterministicTranscriptReadMiss } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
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
const failedTitleMaps = new WeakSet<Map<string, string>>()
const inFlightTitleReads = new InFlightPromiseDedupe<Map<string, string>>(
  0,
  ANTIGRAVITY_METADATA_TITLE_CACHE_MAX
)

export async function readAntigravityMetadataTitles(
  metadataPath: string,
  signal?: AbortSignal,
  onFailedRead?: () => void
): Promise<Map<string, string>> {
  if (signal?.aborted) {
    return new Map()
  }
  const scope = titleLookupScope.getStore()
  const pending =
    scope?.get(metadataPath) ?? readAntigravityMetadataTitlesForPath(metadataPath, signal)
  scope?.set(metadataPath, pending)
  const titles = await pending
  if (failedTitleMaps.has(titles)) {
    onFailedRead?.()
  }
  return titles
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
  } catch (error) {
    const empty = new Map<string, string>()
    if (!signal?.aborted && !isDeterministicTranscriptReadMiss(error)) {
      failedTitleMaps.add(empty)
    }
    return empty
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

  const fail = (): AntigravityMetadataTitleCacheEntry => {
    if (metadataTitleCache.get(metadataPath) === pending) {
      metadataTitleCache.delete(metadataPath)
    }
    const empty = new Map<string, string>()
    if (!signal?.aborted) {
      failedTitleMaps.add(empty)
    }
    return { signature, titles: empty }
  }
  let transientError = false
  const pending = readLocalAntigravityHistory(metadataPath, signal, () => {
    transientError = true
  }).then(
    (content) =>
      transientError || signal?.aborted
        ? fail()
        : { signature, titles: antigravityMetadataTitles(content) },
    fail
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
