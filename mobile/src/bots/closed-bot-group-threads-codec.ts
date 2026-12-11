import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

export type ClosedBotGroupThreadsRecord = Record<string, string[]>

export type PendingClosedThreadChange = {
  scope: string
  id: string
  closed: boolean
}

export function closedBotGroupThreadsScope(executionHost?: ExecutionHostId): string {
  return executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID
    ? executionHost
    : LOCAL_EXECUTION_HOST_ID
}

function uniqueThreadIds(value: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

export function parseClosedBotGroupThreads(raw: string | null): ClosedBotGroupThreadsRecord {
  if (raw === null) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {}
  }
  const record: ClosedBotGroupThreadsRecord = {}
  for (const [scope, ids] of Object.entries(parsed)) {
    if (scope.length > 0 && Array.isArray(ids)) {
      const cleaned = uniqueThreadIds(ids)
      if (cleaned.length > 0) {
        record[scope] = cleaned
      }
    }
  }
  return record
}

export function serializeClosedBotGroupThreads(
  record: Readonly<Record<string, readonly string[]>>,
  activeScope: string,
  maxChars = PAGE_STORAGE_MAX_VALUE_CHARS
): string | null {
  const next: ClosedBotGroupThreadsRecord = {}
  for (const [scope, ids] of Object.entries(record)) {
    const cleaned = uniqueThreadIds(ids)
    if (cleaned.length > 0) {
      next[scope] = cleaned
    }
  }
  if (Object.keys(next).length === 0) {
    return null
  }
  let serialized = JSON.stringify(next)
  if (serialized.length <= maxChars) {
    return serialized
  }
  // Trim other scopes first, then oldest IDs in the active scope, so the newest closure survives the bridge value cap.
  const scopes = [...Object.keys(next).filter((scope) => scope !== activeScope), activeScope]
  for (const scope of scopes) {
    const ids = next[scope]
    while (ids && ids.length > 0 && serialized.length > maxChars) {
      ids.shift()
      if (ids.length === 0) {
        delete next[scope]
      }
      serialized = Object.keys(next).length === 0 ? '' : JSON.stringify(next)
    }
  }
  return serialized.length > 0 && serialized.length <= maxChars ? serialized : null
}

export function applyClosedThreadChange(
  record: ClosedBotGroupThreadsRecord,
  scope: string,
  id: string,
  closed: boolean
): ClosedBotGroupThreadsRecord {
  const current = record[scope] ?? []
  const alreadyClosed = current.includes(id)
  if (closed === alreadyClosed) {
    return record
  }
  const nextIds = closed ? [...current, id] : current.filter((item) => item !== id)
  const next: ClosedBotGroupThreadsRecord = { ...record }
  if (nextIds.length === 0) {
    delete next[scope]
  } else {
    next[scope] = nextIds
  }
  return next
}

export function applyPendingClosedThreadChanges(
  loaded: ClosedBotGroupThreadsRecord,
  pending: readonly PendingClosedThreadChange[]
): ClosedBotGroupThreadsRecord {
  let next = loaded
  for (const change of pending) {
    next = applyClosedThreadChange(next, change.scope, change.id, change.closed)
  }
  return next
}
