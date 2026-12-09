import type { BrowserHistoryEntry } from '../../shared/browser/workspaces/browser-workspace-types'

export type BrowserHistorySqliteFormat = 'chromium' | 'firefox' | 'safari'

export type BrowserHistorySqliteReadResult =
  | { status: 'ok'; entries: BrowserHistoryEntry[]; skippedCount: number }
  | { status: 'missing' }
  | { status: 'locked' }
  | { status: 'permission-denied' }
  | { status: 'error' }

export function browserHistoryReadFailure(): BrowserHistorySqliteReadResult {
  return { status: 'error' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isBrowserHistoryEntry(value: unknown): value is BrowserHistoryEntry {
  return (
    isRecord(value) &&
    typeof value.url === 'string' &&
    typeof value.normalizedUrl === 'string' &&
    typeof value.title === 'string' &&
    typeof value.lastVisitedAt === 'number' &&
    Number.isFinite(value.lastVisitedAt) &&
    typeof value.visitCount === 'number' &&
    Number.isFinite(value.visitCount)
  )
}

export function parseBrowserHistoryReadResult(
  value: unknown
): BrowserHistorySqliteReadResult | null {
  if (!isRecord(value) || typeof value.status !== 'string') {
    return null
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
