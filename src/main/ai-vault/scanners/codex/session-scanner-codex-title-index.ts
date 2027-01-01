import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, join } from 'node:path'
import type { Stats } from 'node:fs'
import { readCodexIndexUpdate, type CodexIndexRead } from './session-scanner-codex-index-read'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '#shared/concurrency/in-flight-promise-dedupe'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isDeterministicTranscriptReadMiss } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'

// Thread names may arrive here after the transcript was written.

const CODEX_SESSION_INDEX_FILE = 'session_index.jsonl'
// Bound full title maps retained for custom and WSL homes across a long-lived process.
const CODEX_SESSION_INDEX_TITLE_CACHE_MAX = 64

type CodexSessionIndexTitleCacheEntry = {
  signature: string
  titles: Map<string, string>
  read?: CodexIndexRead
}

const titleLookupScope = new AsyncLocalStorage<Map<string, Promise<Map<string, string>>>>()

export function withCodexSessionIndexTitles<T>(read: () => Promise<T>): Promise<T> {
  return titleLookupScope.run(new Map(), read)
}

const codexSessionIndexTitleCache = new Map<string, Promise<CodexSessionIndexTitleCacheEntry>>()
const failedTitleMaps = new WeakSet<Map<string, string>>()
const inFlightTitleReads = new InFlightPromiseDedupe<Map<string, string>>(
  0,
  CODEX_SESSION_INDEX_TITLE_CACHE_MAX
)

export async function readCodexSessionIndexTitle(
  sessionFilePath: string,
  codexHome: string | null,
  sessionId: string
): Promise<string | null> {
  const resolvedCodexHome = codexHome ?? codexHomeFromSessionFilePath(sessionFilePath)
  if (!resolvedCodexHome) {
    return null
  }
  const titleBySessionId = await readCodexSessionIndexTitles(resolvedCodexHome)
  return titleBySessionId.get(sessionId) ?? null
}

export function codexHomeFromSessionFilePath(sessionFilePath: string): string | null {
  let currentDir = dirname(sessionFilePath)
  while (currentDir && dirname(currentDir) !== currentDir) {
    if (['sessions', 'archived_sessions'].includes(basename(currentDir))) {
      return dirname(currentDir)
    }
    currentDir = dirname(currentDir)
  }
  return null
}

export async function readCodexSessionIndexTitles(
  codexHome: string,
  onFailedRead?: () => void
): Promise<Map<string, string>> {
  const scope = titleLookupScope.getStore()
  const pending = scope?.get(codexHome) ?? readCodexSessionIndexTitlesForHome(codexHome)
  scope?.set(codexHome, pending)
  const titles = await pending
  if (failedTitleMaps.has(titles)) {
    onFailedRead?.()
  }
  return titles
}

async function readCodexSessionIndexTitlesForHome(codexHome: string): Promise<Map<string, string>> {
  const indexPath = join(codexHome, CODEX_SESSION_INDEX_FILE)
  let signature: string
  let indexStat: Stats
  try {
    indexStat = await wslGatedStat(indexPath, 'scan')
    signature = `${indexStat.dev}:${indexStat.ino}:${indexStat.size}:${indexStat.mtimeMs}:${indexStat.ctimeMs}`
  } catch (error) {
    const empty = new Map<string, string>()
    if (!isDeterministicTranscriptReadMiss(error)) {
      failedTitleMaps.add(empty)
    }
    return empty
  }

  const cachedTitles = await readCachedCodexSessionIndexTitles(codexHome, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  // A shared WSL stat resumes cache misses together; share the reload before opening the index.
  return inFlightTitleReads.run(stableInFlightKey([codexHome, signature]), () =>
    loadCodexSessionIndexTitles(codexHome, indexPath, signature, indexStat)
  )
}

async function loadCodexSessionIndexTitles(
  codexHome: string,
  indexPath: string,
  signature: string,
  indexStat: Stats
): Promise<Map<string, string>> {
  const cachedTitles = await readCachedCodexSessionIndexTitles(codexHome, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  const previous = await codexSessionIndexTitleCache.get(codexHome)
  const pending = readCodexIndexUpdate(indexPath, indexStat, previous?.read).then(
    (read) => ({ signature, titles: read.titles, read }),
    () => {
      // Failed reads must retry even if the file signature stays unchanged.
      if (codexSessionIndexTitleCache.get(codexHome) === pending) {
        codexSessionIndexTitleCache.delete(codexHome)
      }
      const empty = new Map<string, string>()
      failedTitleMaps.add(empty)
      return { signature, titles: empty }
    }
  )
  storeCodexSessionIndexTitleCacheEntry(codexHome, pending)
  return (await pending).titles
}

async function readCachedCodexSessionIndexTitles(
  codexHome: string,
  signature: string
): Promise<Map<string, string> | undefined> {
  const cached = codexSessionIndexTitleCache.get(codexHome)
  if (!cached) {
    return undefined
  }
  const entry = await cached
  if (entry.signature !== signature) {
    return undefined
  }
  // Refresh recency only for the still-current promise; resurrecting an evicted one bypasses the cap.
  if (codexSessionIndexTitleCache.get(codexHome) === cached) {
    codexSessionIndexTitleCache.delete(codexHome)
    codexSessionIndexTitleCache.set(codexHome, cached)
  }
  return entry.titles
}

function storeCodexSessionIndexTitleCacheEntry(
  codexHome: string,
  pending: Promise<CodexSessionIndexTitleCacheEntry>
): void {
  codexSessionIndexTitleCache.delete(codexHome)
  codexSessionIndexTitleCache.set(codexHome, pending)
  if (codexSessionIndexTitleCache.size > CODEX_SESSION_INDEX_TITLE_CACHE_MAX) {
    const oldest = codexSessionIndexTitleCache.keys().next()
    if (!oldest.done) {
      codexSessionIndexTitleCache.delete(oldest.value)
    }
  }
}
