import { AsyncLocalStorage } from 'node:async_hooks'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { extractString } from '../../../../shared/text/trimmed-string'
import { columnExists, tableExists } from '../../../opencode-usage/schema-helpers'
import { isSqliteAvailable } from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import { readLocalAntigravityHistory } from './session-scanner-antigravity-history'
import { antigravityMetadataTitles } from './session-scanner-antigravity-metadata'

// Bound cached title maps across local, custom, and WSL Antigravity homes.
const ANTIGRAVITY_METADATA_TITLE_CACHE_MAX = 32
const SUMMARY_TABLE = 'conversation_summaries'
const MAX_ID_LENGTH = 512
const CACHE_METADATA_RE = /^(.+)([\\/])cache[\\/]conversation_metadata\.json$/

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
  const pending = readAntigravityMetadataTitlesForPath(metadataPath, signal).then(
    (titles) => {
      if (signal?.aborted && scope?.get(metadataPath) === pending) {
        scope.delete(metadataPath)
      }
      return titles
    },
    (error) => {
      if (scope?.get(metadataPath) === pending) {
        scope.delete(metadataPath)
      }
      throw error
    }
  )
  scope?.set(metadataPath, pending)
  return pending
}

async function statSignature(path: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const stat = await wslGatedStat(path, 'scan', signal)
    return stat.isFile()
      ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
      : null
  } catch {
    return null
  }
}

function summaryDbPathFromMetadataPath(metadataPath: string): string | null {
  const match = CACHE_METADATA_RE.exec(metadataPath)
  return match ? `${match[1]}${match[2]}conversation_summaries.db` : null
}

function readAntigravitySummaryDbTitles(dbPath: string): Map<string, string> | null {
  const titles = new Map<string, string>()
  if (!isSqliteAvailable()) {
    return titles
  }
  try {
    return readOpenCodeDatabase({
      dbPath,
      read: (db) => {
        if (
          !tableExists(db, SUMMARY_TABLE) ||
          !columnExists(db, SUMMARY_TABLE, 'conversation_id') ||
          !columnExists(db, SUMMARY_TABLE, 'title')
        ) {
          return titles
        }
        const statement = db.prepare(
          `SELECT conversation_id, title FROM ${SUMMARY_TABLE} WHERE typeof(conversation_id) = 'text' AND octet_length(conversation_id) <= ${MAX_ID_LENGTH} AND typeof(title) = 'text' AND length(title) > 0`
        )
        for (const row of statement.iterate()) {
          const record = asRecord(row)
          const id = record ? extractString(record.conversation_id) : null
          const rawTitle = record && typeof record.title === 'string' ? record.title : null
          const title = rawTitle ? normalizeTitleText(rawTitle) : null
          if (id && id.length <= MAX_ID_LENGTH && title) {
            titles.set(id, title)
          }
        }
        return titles
      }
    })
  } catch {
    return null
  }
}

async function readAntigravityMetadataTitlesForPath(
  metadataPath: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  if (signal?.aborted) {
    return new Map()
  }
  const dbPath = summaryDbPathFromMetadataPath(metadataPath)
  const [jsonSig, dbSig, walSig] = await Promise.all([
    statSignature(metadataPath, signal),
    dbPath ? statSignature(dbPath, signal) : Promise.resolve(null),
    dbPath ? statSignature(`${dbPath}-wal`, signal) : Promise.resolve(null)
  ])
  if (jsonSig === null && dbSig === null) {
    return new Map()
  }
  const signature = `${jsonSig ?? ''}|${dbSig ?? ''}|${walSig ?? ''}`

  const cachedTitles = await readCachedTitles(metadataPath, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  return inFlightTitleReads.run(stableInFlightKey([metadataPath, signature]), () =>
    loadTitles(metadataPath, dbPath, jsonSig !== null, dbSig !== null, signature, signal)
  )
}

async function loadTitles(
  metadataPath: string,
  dbPath: string | null,
  hasJson: boolean,
  hasDb: boolean,
  signature: string,
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const cachedTitles = await readCachedTitles(metadataPath, signature)
  if (cachedTitles) {
    return cachedTitles
  }

  let cacheValid = true
  const pending = (
    hasJson ? readLocalAntigravityHistory(metadataPath, signal) : Promise.resolve(null)
  ).then(
    (content) => {
      if (signal?.aborted) {
        cacheValid = false
        if (metadataTitleCache.get(metadataPath) === pending) {
          metadataTitleCache.delete(metadataPath)
        }
        return { signature, titles: new Map<string, string>() }
      }
      const titles = antigravityMetadataTitles(content)
      if (hasDb && dbPath) {
        const dbTitles = readAntigravitySummaryDbTitles(dbPath)
        if (dbTitles === null) {
          cacheValid = false
          if (metadataTitleCache.get(metadataPath) === pending) {
            metadataTitleCache.delete(metadataPath)
          }
        } else {
          for (const [id, title] of dbTitles) {
            titles.set(id, title)
          }
        }
      }
      return { signature, titles }
    },
    () => {
      cacheValid = false
      if (metadataTitleCache.get(metadataPath) === pending) {
        metadataTitleCache.delete(metadataPath)
      }
      return { signature, titles: new Map<string, string>() }
    }
  )
  storeCacheEntry(metadataPath, pending)
  const entry = await pending
  if (!cacheValid && metadataTitleCache.get(metadataPath) === pending) {
    metadataTitleCache.delete(metadataPath)
  }
  return entry.titles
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
