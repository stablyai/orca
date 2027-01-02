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
  failed?: boolean
  signature: string
  titles: Map<string, string>
}

const titleLookupScope = new AsyncLocalStorage<
  Map<string, Promise<AntigravityMetadataTitleCacheEntry>>
>()

export function withAntigravityMetadataTitles<T>(read: () => Promise<T>): Promise<T> {
  return titleLookupScope.run(new Map(), read)
}

const metadataTitleCache = new Map<string, Promise<AntigravityMetadataTitleCacheEntry>>()
const inFlightTitleReads = new InFlightPromiseDedupe<AntigravityMetadataTitleCacheEntry>(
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
  const { titles, failed } = await pending
  if (failed) {
    onFailedRead?.()
  }
  return titles
}

async function readAntigravityMetadataTitlesForPath(
  metadataPath: string,
  signal?: AbortSignal
): Promise<AntigravityMetadataTitleCacheEntry> {
  let signature: string
  try {
    const stat = await wslGatedStat(metadataPath, 'scan', signal)
    if (!stat.isFile()) {
      return { signature: '', titles: new Map() }
    }
    signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch (error) {
    return {
      signature: '',
      titles: new Map(),
      failed: !signal?.aborted && !isDeterministicTranscriptReadMiss(error)
    }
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
): Promise<AntigravityMetadataTitleCacheEntry> {
  const cachedTitles = await readCachedTitles(metadataPath, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  const fail = (): AntigravityMetadataTitleCacheEntry => {
    if (metadataTitleCache.get(metadataPath) === pending) {
      metadataTitleCache.delete(metadataPath)
    }
    return { signature, titles: new Map(), failed: true }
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
  return pending
}

async function readCachedTitles(
  metadataPath: string,
  signature: string
): Promise<AntigravityMetadataTitleCacheEntry | undefined> {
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
  return entry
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
