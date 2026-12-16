import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

export type ClosedBotGroupThreadsRecord = Record<string, string[]>

export type ParsedClosedBotGroupThreadsDeviceValue =
  | {
      readonly kind: 'ok'
      readonly record: ClosedBotGroupThreadsRecord
      readonly savedAt: number | null
      readonly legacyClearPending: boolean
    }
  | { readonly kind: 'unsupported-version' }
  | { readonly kind: 'corrupt' }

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

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v)

function normalizeClosedBotGroupThreadsRecord(
  parsed: Record<string, unknown>
): ClosedBotGroupThreadsRecord {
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

export function parseClosedBotGroupThreads(raw: string | null): ClosedBotGroupThreadsRecord {
  if (raw === null) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? normalizeClosedBotGroupThreadsRecord(parsed) : {}
  } catch {
    return {}
  }
}

export function parseClosedBotGroupThreadsDeviceValue(
  value: unknown
): ParsedClosedBotGroupThreadsDeviceValue {
  if (!isPlainObject(value)) {
    return { kind: 'corrupt' }
  }
  if (!('v' in value)) {
    const record = normalizeClosedBotGroupThreadsRecord(value)
    return { kind: 'ok', record, savedAt: null, legacyClearPending: false }
  }
  if (value.v !== 1) {
    return typeof value.v === 'number' ? { kind: 'unsupported-version' } : { kind: 'corrupt' }
  }
  if (!isPlainObject(value.record)) {
    return { kind: 'corrupt' }
  }
  const savedAt =
    typeof value.savedAt === 'number' && Number.isFinite(value.savedAt) ? value.savedAt : null
  return {
    kind: 'ok',
    record: normalizeClosedBotGroupThreadsRecord(value.record),
    savedAt,
    legacyClearPending: value.legacyClearPending === true
  }
}

function trimClosedBotGroupThreads(
  next: ClosedBotGroupThreadsRecord,
  activeScope: string,
  maxChars: number,
  encodeRecord: (candidate: ClosedBotGroupThreadsRecord) => string,
  emptyEncoded: () => string | null
): string | null {
  let encoded = encodeRecord(next)
  if (encoded.length <= maxChars) {
    return encoded
  }
  // Trim other scopes first, then oldest IDs in the active scope, so the newest closure survives the cap.
  const scopes = [...Object.keys(next).filter((scope) => scope !== activeScope), activeScope]
  for (const scope of scopes) {
    const ids = next[scope]
    if (!ids?.length) {
      continue
    }
    const withoutScope = removeClosedThreadScope(next, scope)
    const fallback = Object.keys(withoutScope).length ? encodeRecord(withoutScope) : emptyEncoded()
    if (fallback !== null && fallback.length > maxChars) {
      delete next[scope]
      encoded = fallback
      continue
    }
    let [low, high, best] = [1, ids.length, fallback]
    while (low < high) {
      const drop = Math.floor((low + high) / 2)
      const candidate = encodeRecord({ ...next, [scope]: ids.slice(drop) })
      if (candidate.length <= maxChars) {
        best = candidate
        high = drop
      } else {
        low = drop + 1
      }
    }
    // Binary search is exact for JSON and approximate for gzip; check the newest closure explicitly so it survives if it fits.
    if (best === fallback && ids.length > 1) {
      const newest = encodeRecord({ ...next, [scope]: ids.slice(-1) })
      best = newest.length <= maxChars ? newest : best
    }
    return best
  }
  return encoded.length > 0 && encoded.length <= maxChars ? encoded : null
}

export function encodeClosedBotGroupThreadsDeviceValue(
  record: Readonly<Record<string, readonly string[]>>,
  activeScope: string,
  savedAt: number,
  options: {
    legacyClearPending?: boolean
    maxEncodedChars?: number
    encode?: (v: unknown) => string
  } = {}
): string | null {
  const maxChars = options.maxEncodedChars ?? DEVICE_STORE_MAX_VALUE_LENGTH
  const encode = options.encode ?? encodeDeviceStoreValue
  const extra = options.legacyClearPending ? { legacyClearPending: true } : {}
  const encodeRecord = (candidate: ClosedBotGroupThreadsRecord): string =>
    encode({ v: 1, savedAt, record: candidate, ...extra })
  const next = normalizeClosedBotGroupThreadsRecord(record)
  const emptyEncoded = () => (options.legacyClearPending ? encodeRecord({}) : null)
  if (Object.keys(next).length === 0) {
    const empty = emptyEncoded()
    return empty !== null && empty.length <= maxChars ? empty : null
  }
  return trimClosedBotGroupThreads(next, activeScope, maxChars, encodeRecord, emptyEncoded)
}

export function serializeClosedBotGroupThreads(
  record: Readonly<Record<string, readonly string[]>>,
  activeScope: string,
  maxChars = PAGE_STORAGE_MAX_VALUE_CHARS
): string | null {
  const next = normalizeClosedBotGroupThreadsRecord(record)
  return Object.keys(next).length === 0
    ? null
    : trimClosedBotGroupThreads(next, activeScope, maxChars, JSON.stringify, () => null)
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

export function removeClosedThreadScope(
  record: ClosedBotGroupThreadsRecord,
  scope: string
): ClosedBotGroupThreadsRecord {
  const next: ClosedBotGroupThreadsRecord = { ...record }
  delete next[scope]
  return next
}
