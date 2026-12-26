import { queryAntigravitySummaryTitles } from './session-scanner-antigravity-summaries-db-title-query'
import {
  openAntigravitySummaryDb,
  queryAntigravitySummaryWorkspaces,
  type OpenedAntigravitySummaryDb
} from './session-scanner-antigravity-summaries-db-query'

const GUEST_HANDLE_CACHE_LIMIT = 12
const GUEST_HANDLE_IDLE_MS = 5_000

type CachedGuestHandle = {
  opened: OpenedAntigravitySummaryDb
  timer: ReturnType<typeof setTimeout>
}

const guestHandles = new Map<string, CachedGuestHandle>()

function evictGuestHandle(dbPath: string): void {
  const entry = guestHandles.get(dbPath)
  if (!entry) {
    return
  }
  clearTimeout(entry.timer)
  guestHandles.delete(dbPath)
  entry.opened.close()
}

function storeGuestHandle(dbPath: string, opened: OpenedAntigravitySummaryDb): void {
  evictGuestHandle(dbPath)
  while (guestHandles.size >= GUEST_HANDLE_CACHE_LIMIT) {
    const oldest = guestHandles.keys().next().value
    if (oldest === undefined) {
      break
    }
    evictGuestHandle(oldest)
  }
  const timer = setTimeout(() => evictGuestHandle(dbPath), GUEST_HANDLE_IDLE_MS)
  timer.unref?.()
  guestHandles.set(dbPath, { opened, timer })
}

/** Reuse one read-only handle across worker batches until explicitly closed or idle. */
export function queryCachedAntigravitySummaryWorkspaces(
  dbPath: string,
  conversationIds: readonly string[]
): [string, string][] | null {
  if (conversationIds.length === 0) {
    return []
  }
  return withCachedSummaryDb(dbPath, (opened) =>
    queryAntigravitySummaryWorkspaces(opened, conversationIds)
  )
}

/** Titles live in the same handle's table, so a title batch never reopens the database. */
export function queryCachedAntigravitySummaryTitles(
  dbPath: string,
  conversationIds: readonly string[]
): [string, string][] | null {
  if (conversationIds.length === 0) {
    return []
  }
  return withCachedSummaryDb(dbPath, (opened) =>
    queryAntigravitySummaryTitles(opened, conversationIds)
  )
}

function withCachedSummaryDb<T>(
  dbPath: string,
  read: (opened: OpenedAntigravitySummaryDb) => T
): T | null {
  const existing = guestHandles.get(dbPath)
  if (existing) {
    existing.timer.refresh?.()
    try {
      return read(existing.opened)
    } catch {
      evictGuestHandle(dbPath)
    }
  }
  const opened = openAntigravitySummaryDb(dbPath)
  if (!opened) {
    return null
  }
  storeGuestHandle(dbPath, opened)
  try {
    return read(opened)
  } catch (error) {
    evictGuestHandle(dbPath)
    throw error
  }
}

export function closeCachedAntigravitySummaryDb(dbPath?: string): void {
  if (dbPath !== undefined) {
    evictGuestHandle(dbPath)
    return
  }
  for (const key of guestHandles.keys()) {
    evictGuestHandle(key)
  }
}
