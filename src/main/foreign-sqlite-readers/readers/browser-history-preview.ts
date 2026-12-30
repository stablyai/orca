import { closeSync, fstatSync, lstatSync, openSync } from 'node:fs'
import type { BrowserHistorySqliteReadResult } from '../browser-history-result'
import { historyFileSignature } from '../browser-history-source'
import type { BrowserHistoryRequest } from '../foreign-sqlite-reader-protocol'
import { readBrowserHistorySqlite } from './browser-history'
import { SELECTED_FILE_FLAGS } from './browser-history-snapshot'

// The history worker drops its last preview on the next request or when the worker goes idle.
let lastPreview:
  | {
      key: string
      stamp: string
      result: Extract<BrowserHistorySqliteReadResult, { status: 'ok' }>
      startedAt: number
    }
  | undefined

function readableStamp(path: string, settledBefore: bigint, requireEmpty = false): string | null {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!info) {
    return 'missing'
  }
  if (
    !info.isFile() ||
    (requireEmpty && info.size !== 0n) ||
    info.ctimeMs >= settledBefore ||
    info.mtimeMs >= settledBefore
  ) {
    return null
  }
  const fd = openSync(path, SELECTED_FILE_FLAGS)
  try {
    const signature = historyFileSignature(info)
    return historyFileSignature(fstatSync(fd, { bigint: true })) === signature ? signature : null
  } finally {
    closeSync(fd)
  }
}

function settledStamp(path: string): string | null {
  try {
    // Coarse file timestamps can hide writes in the current tick.
    const settledBefore = BigInt(Date.now() - 3000)
    const database = readableStamp(path, settledBefore)
    if (!database || database === 'missing') {
      return null
    }
    const wal = readableStamp(`${path}-wal`, settledBefore)
    const journal = readableStamp(`${path}-journal`, settledBefore, true)
    // A checkpoint can write the database and remove the WAL between these checks.
    return wal && journal && historyFileSignature(lstatSync(path, { bigint: true })) === database
      ? `${database}|${wal}|${journal}`
      : null
  } catch {
    return null
  }
}

// Keep the three most recent folder snapshots in the worker until selected or idle teardown.
const folderPreviews = new Map<
  string,
  { result: Extract<BrowserHistorySqliteReadResult, { status: 'ok' }>; startedAt: number }
>()

function readFolderHistory(
  request: BrowserHistoryRequest,
  startedAt: number
): BrowserHistorySqliteReadResult {
  const { dbPath, format, fileIdentity, scope } = request
  const key = JSON.stringify([scope?.rendererId, scope?.folderId, dbPath, format, fileIdentity])
  const cached = folderPreviews.get(key)
  folderPreviews.delete(key)
  if (scope?.purpose === 'import' && cached) {
    return cached.result
  }
  const result = readBrowserHistorySqlite(dbPath, format, fileIdentity)
  if (scope?.purpose === 'preview' && result.status === 'ok' && result.entries.length) {
    const oldest = folderPreviews.keys().next().value
    if (folderPreviews.size >= 3 && oldest) {
      folderPreviews.delete(oldest)
    }
    folderPreviews.set(key, { result, startedAt })
  }
  return result
}

export function readHistoryForImport(
  request: BrowserHistoryRequest
): BrowserHistorySqliteReadResult {
  const prior = lastPreview
  lastPreview = undefined
  const { dbPath, format, fileIdentity, scope } = request
  const startedAt = Date.now()
  for (const [key, preview] of folderPreviews) {
    if (startedAt < preview.startedAt || startedAt - preview.startedAt >= 30_000) {
      folderPreviews.delete(key)
    }
  }
  // Windows can defer write timestamps until the last writer closes its handle.
  if (!scope || process.platform === 'win32' || /^[\\/]{2}/.test(dbPath)) {
    return readBrowserHistorySqlite(dbPath, format, fileIdentity)
  }
  if (fileIdentity) {
    return scope.folderId
      ? readFolderHistory(request, startedAt)
      : readBrowserHistorySqlite(dbPath, format, fileIdentity)
  }

  const key = JSON.stringify([scope.rendererId, dbPath, format])
  if (scope.purpose === 'import') {
    if (
      prior?.key === key &&
      startedAt >= prior.startedAt &&
      startedAt - prior.startedAt < 30_000 &&
      prior.result.entries.every((entry) => entry.lastVisitedAt <= startedAt) &&
      settledStamp(dbPath) === prior.stamp
    ) {
      return prior.result
    }
    return readBrowserHistorySqlite(dbPath, format)
  }

  const stamp = settledStamp(dbPath)
  const result = readBrowserHistorySqlite(dbPath, format)
  if (result.status === 'ok' && stamp && !result.clamped && settledStamp(dbPath) === stamp) {
    lastPreview = { key, stamp, result, startedAt }
  }
  return result
}
