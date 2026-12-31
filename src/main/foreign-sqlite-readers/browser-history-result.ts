import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { isPlainRecord } from '#shared/validation/plain-record'

export type BrowserHistorySqliteFormat = 'chromium' | 'firefox' | 'safari'

export type BrowserHistorySqliteReadResult =
  | { status: 'ok'; entries: BrowserHistoryEntry[]; skippedCount: number }
  | { status: 'missing' }
  | { status: 'locked' }
  | { status: 'permission-denied' }
  | { status: 'error' }

export type BrowserHistoryWorkerResult =
  | BrowserHistorySqliteReadResult
  | { status: 'count'; count: number }

export function browserHistoryCountResult(
  result: BrowserHistoryWorkerResult
): BrowserHistoryWorkerResult {
  return result.status === 'ok' ? { status: 'count', count: result.entries.length } : result
}

export function browserHistoryReadFailure(): BrowserHistorySqliteReadResult {
  return { status: 'error' }
}

function isBrowserHistoryEntry(value: unknown): value is BrowserHistoryEntry {
  return (
    isPlainRecord(value) &&
    typeof value.url === 'string' &&
    typeof value.normalizedUrl === 'string' &&
    typeof value.title === 'string' &&
    typeof value.lastVisitedAt === 'number' &&
    Number.isFinite(value.lastVisitedAt) &&
    typeof value.visitCount === 'number' &&
    Number.isFinite(value.visitCount)
  )
}

export function parseBrowserHistoryReadResult(value: unknown): BrowserHistoryWorkerResult | null {
  if (!isPlainRecord(value) || typeof value.status !== 'string') {
    return null
  }
  if (
    value.status === 'count' &&
    typeof value.count === 'number' &&
    Number.isSafeInteger(value.count) &&
    value.count >= 0
  ) {
    return { status: 'count', count: value.count }
  }
  if (
    value.status === 'missing' ||
    value.status === 'locked' ||
    value.status === 'permission-denied' ||
    value.status === 'error'
  ) {
    return { status: value.status }
  }
  if (
    value.status === 'ok' &&
    Array.isArray(value.entries) &&
    value.entries.every(isBrowserHistoryEntry) &&
    typeof value.skippedCount === 'number'
  ) {
    return { status: 'ok', entries: value.entries, skippedCount: value.skippedCount }
  }
  return null
}
