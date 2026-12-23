import type { JournalSqlPointReadResult } from './journal-sql-point-read'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderResult
} from './journal-sql-reader-protocol'
import { JOURNAL_READER_REPLY_BYTE_LIMIT } from './journal-sql-reader-reply-limit'

type History = Extract<JournalSqlPointReadResult, { kind: 'pi-history' | 'codex-history' }>
type Value = string | null | { id: string; label: string | null }[]
type Collection = string[] | Set<string> | Map<string, Value>
export type HistoryChunk = { field: string; values: Collection }
const budget = JOURNAL_READER_REPLY_BYTE_LIMIT / 8

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Native copies retain both the original ordered IDs and their membership set.
function* collections(history: History['history']): Generator<[string, Collection]> {
  for (const [field, value] of Object.entries(history)) {
    if ((value instanceof Set || value instanceof Map) && value.size) {
      yield [field, value]
    }
  }
  const origin = 'origin' in history && history.origin
  const ids = isRecord(origin) && isRecord(origin.raw) && origin.raw.ids
  if (Array.isArray(ids) && ids.length && ids.every((id) => typeof id === 'string')) {
    yield ['origin', ids]
  }
}

function withIds(origin: unknown, ids: Collection | undefined) {
  if (!isRecord(origin) || !isRecord(origin.raw) || !Array.isArray(ids)) {
    throw new Error('invalid history origin')
  }
  return { ...origin, raw: { ...origin.raw, ids } }
}

function empty(source: Collection): Collection {
  return Array.isArray(source) ? [] : source instanceof Map ? new Map() : new Set()
}

function append(target: Collection, key: string | number, value: Value) {
  if (target instanceof Map && typeof key === 'string') {
    target.set(key, value)
  } else if (target instanceof Set && typeof key === 'string') {
    target.add(key)
  } else if (Array.isArray(target) && typeof value === 'string') {
    target.push(value)
  } else {
    throw new Error('invalid history collection')
  }
}

// Count UTF-16 plus framing without serializing an oversized aggregate just to measure it.
function cost(key: string | number, value: Value): number {
  const bytes = Array.isArray(value)
    ? value.reduce((n, { id, label }) => n + cost(id, label), 0)
    : 2 * (value?.length ?? 0)
  return 32 + 2 * (typeof key === 'string' ? key.length : 0) + bytes
}

function large(history: History['history']) {
  let bytes = 0
  for (const [, source] of collections(history)) {
    for (const [key, value] of source.entries()) {
      bytes += cost(key, source instanceof Set ? null : value)
      if (bytes > budget) {
        return true
      }
    }
  }
  return false
}

function* chunks(result: History): Generator<HistoryChunk, History> {
  const history = { ...result.history }
  for (const [field, source] of collections(history)) {
    let values = empty(source)
    let bytes = 0
    for (const [key, value] of source.entries()) {
      const size = cost(key, source instanceof Set ? null : value)
      if (bytes + size > budget && bytes) {
        yield { field, values }
        values = empty(source)
        bytes = 0
      }
      append(values, key, value)
      bytes += size
    }
    yield { field, values }
    if (field === 'origin' && 'origin' in history) {
      history.origin = withIds(history.origin, [])
    } else {
      Reflect.deleteProperty(history, field)
    }
  }
  return Object.assign({ ...result }, { history })
}

// All chunks belong to one completed point read. Never hold the WAL snapshot across IPC.
export class JournalProviderHistoryPages {
  private readonly active = new Map<
    number,
    { pages: ReturnType<typeof chunks>; next: number; timer: NodeJS.Timeout }
  >()

  start(id: number, result: JournalSqlPointReadResult): JournalSqlReaderResult {
    if (
      (result.kind !== 'pi-history' && result.kind !== 'codex-history') ||
      !large(result.history)
    ) {
      return { type: 'point', id, result }
    }
    // A lost continuation or failed relay must not retain the result indefinitely.
    const timer = setTimeout(() => this.active.delete(id), 60_000)
    timer.unref()
    this.active.set(id, { pages: chunks(result), next: 0, timer })
    return this.next(id, { kind: 'history-page', cursor: id, index: 0 })
  }

  next(
    id: number,
    op: Extract<JournalSqlReaderOperation, { kind: 'history-page' | 'history-release' }>
  ): JournalSqlReaderResult {
    const held = this.active.get(op.cursor)
    if (op.kind === 'history-release') {
      clearTimeout(held?.timer)
      this.active.delete(op.cursor)
      return { id, type: 'released' }
    }
    if (!held || held.next !== op.index) {
      throw new Error('invalid history page cursor')
    }
    const part = held.pages.next()
    if (part.done) {
      clearTimeout(held.timer)
      this.active.delete(op.cursor)
      return { type: 'point', id, result: part.value }
    }
    held.timer.refresh()
    return { type: 'history-page', id, cursor: op.cursor, index: held.next++, ...part.value }
  }
}

type Request = { id: number; result: Promise<JournalSqlReaderResult> }
type Reader = {
  request: (
    op: JournalSqlReaderOperation,
    options?: { signal?: AbortSignal }
  ) => Promise<JournalSqlReaderResult>
}
export function collectProviderHistory(
  reader: Reader,
  op: JournalSqlReaderOperation,
  request: Request,
  signal?: AbortSignal
) {
  if (
    op.kind !== 'point' ||
    (op.request.operation.kind !== 'pi-history' && op.request.operation.kind !== 'codex-history')
  ) {
    return request.result
  }
  return collect(reader, request, signal)
}

async function collect(reader: Reader, request: Request, signal?: AbortSignal) {
  const cursor = request.id
  try {
    let reply = await request.result
    if (reply.type !== 'history-page') {
      return reply
    }
    const fields = new Map<string, Collection>()
    let index = 0
    while (reply.type === 'history-page') {
      signal?.throwIfAborted()
      if (reply.cursor !== cursor || reply.index !== index++) {
        throw new Error('unexpected history page')
      }
      const { field, values } = reply
      const prior = fields.get(field)
      if (!prior) {
        fields.set(field, values)
      } else {
        for (const [key, value] of values.entries()) {
          append(prior, key, value)
        }
      }
      reply = await reader.request({ kind: 'history-page', cursor, index }, { signal })
    }
    if (
      reply.type !== 'point' ||
      (reply.result.kind !== 'codex-history' && reply.result.kind !== 'pi-history')
    ) {
      throw new Error('incomplete history')
    }
    if (fields.has('origin') && reply.result.kind === 'codex-history') {
      const history = reply.result.history
      history.origin = withIds(history.origin, fields.get('origin'))
      fields.delete('origin')
    }
    Object.assign(reply.result.history, Object.fromEntries(fields))
    return { ...reply, id: cursor }
  } catch (error) {
    void reader.request({ kind: 'history-release', cursor }).catch(() => {})
    throw error
  }
}
