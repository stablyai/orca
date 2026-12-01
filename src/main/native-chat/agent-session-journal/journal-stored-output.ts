import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../../shared/text/surrogate-safe-text-slice'

// Reads always work; the writer worker sets this once at start from the launch's rollout flag.
let storedOutputWrites = true

export function journalStoredOutputWrites(): boolean {
  return storedOutputWrites
}

export function setJournalStoredOutputWrites(enabled: boolean): void {
  storedOutputWrites = enabled
}

// Format 1: one zstd frame over the text as a JSON string literal, so lone surrogates survive.
const FORMAT_ZSTD_JSON = 1
const MIN_STORED_TEXT_BYTES = 512
// Encoding and the read-back check run inside the writer transaction; larger text stays inline.
export const MAX_STORED_TEXT_BYTES = 2 * 1024 * 1024
// Builds that predate stored outputs show this inline preview, as does this one if a blob is unreadable.
const PREVIEW_HEAD_CHARS = 512
const PREVIEW_TAIL_CHARS = 512
const ZSTD_PARAMS = {
  [constants.ZSTD_c_compressionLevel]: 3,
  [constants.ZSTD_c_checksumFlag]: 1
}

// `jsonBytes`: the restored text's JSON string literal length, so readers size a row without its blob.
type StoredMarker = { truncated: boolean; jsonBytes?: number }
type StoredPayload = AgentJournalBoundedPayload & { stored: StoredMarker }

function bodyPayload(body: AgentJournalItemBody): AgentJournalBoundedPayload | undefined {
  return body.kind === 'tool-call' ? body.output : body.kind === 'diff' ? body.patch : undefined
}

function withPayload<T extends AgentJournalRenderItem>(
  item: T,
  payload: AgentJournalBoundedPayload
): T {
  const body =
    item.body.kind === 'tool-call'
      ? { ...item.body, output: payload }
      : item.body.kind === 'diff'
        ? { ...item.body, patch: payload }
        : item.body
  return { ...item, body }
}

function storedMarker(payload: AgentJournalBoundedPayload | undefined): StoredMarker | null {
  const stored: unknown = payload && 'stored' in payload ? payload.stored : undefined
  return typeof stored === 'object' &&
    stored !== null &&
    'truncated' in stored &&
    typeof stored.truncated === 'boolean'
    ? {
        truncated: stored.truncated,
        ...('jsonBytes' in stored && typeof stored.jsonBytes === 'number'
          ? { jsonBytes: stored.jsonBytes }
          : {})
      }
    : null
}

export function hasJournalStoredOutput(item: AgentJournalRenderItem): boolean {
  return storedMarker(bodyPayload(item.body)) !== null
}

/** Stored output marker metadata from the row payload alone, without touching the blob. */
export function journalStoredOutputMarker(
  item: AgentJournalRenderItem
): { field: 'output' | 'patch'; payload: AgentJournalBoundedPayload; marker: StoredMarker } | null {
  const payload = bodyPayload(item.body)
  const marker = storedMarker(payload)
  if (!payload || !marker) {
    return null
  }
  return { field: item.body.kind === 'diff' ? 'patch' : 'output', payload, marker }
}

/** The JSON length the text an item stores outside its row takes once restored, 0 when it stores none. */
export function journalStoredTextJsonBytes(item: AgentJournalRenderItem): number {
  const payload = bodyPayload(item.body)
  const marker = storedMarker(payload)
  // JSON escapes spend at most six bytes per UTF-8 byte.
  return payload && marker ? (marker.jsonBytes ?? payload.byteLength * 6 + 2) : 0
}

/**
 * The UTF-8 JSON length a stored row's item takes once restored, exactly, from its row text and
 * marker alone; null when the marker records no length.
 */
export function journalStoredRowRestoredBytes(
  rowJson: string,
  item: AgentJournalRenderItem
): number | null {
  const payload = bodyPayload(item.body)
  const marker = storedMarker(payload)
  if (!payload || marker?.jsonBytes === undefined) {
    return null
  }
  const restored = {
    head: '',
    byteLength: payload.byteLength,
    digest: payload.digest,
    truncated: marker.truncated
  }
  // The stored payload's JSON gives way to the restored one, whose empty head becomes the text.
  return (
    Buffer.byteLength(rowJson, 'utf8') -
    Buffer.byteLength(JSON.stringify(payload), 'utf8') +
    Buffer.byteLength(JSON.stringify(restored), 'utf8') -
    2 +
    marker.jsonBytes
  )
}

/** SQL for a row's restored text JSON length from its marker, NULL when the row stores none. */
export const JOURNAL_STORED_JSON_BYTES_SQL = `COALESCE(
  json_extract(payload_json,'$.body.output.stored.jsonBytes'),
  json_extract(payload_json,'$.body.patch.stored.jsonBytes'),
  CASE WHEN json_type(payload_json,'$.body.output.stored') IS NOT NULL
    THEN json_extract(payload_json,'$.body.output.byteLength')*6+2
    WHEN json_type(payload_json,'$.body.patch.stored') IS NOT NULL
    THEN json_extract(payload_json,'$.body.patch.byteLength')*6+2 END)`

/** The row form and its blob, or null when this item's text stays inline. */
export function storeJournalItemOutput<T extends AgentJournalRenderItem>(
  item: T
): { item: T; blob: Buffer } | null {
  const payload = bodyPayload(item.body)
  if (
    !payload ||
    (item.body.kind === 'tool-call' && item.body.state === 'running') ||
    storedMarker(payload) ||
    payload.head.length * 3 < MIN_STORED_TEXT_BYTES ||
    payload.head.length > MAX_STORED_TEXT_BYTES
  ) {
    return null
  }
  const textBytes = Buffer.byteLength(payload.head, 'utf8')
  // Reads bound and check decoding by the recorded length, so a text that disagrees stays inline.
  if (
    textBytes < MIN_STORED_TEXT_BYTES ||
    textBytes > MAX_STORED_TEXT_BYTES ||
    textBytes > payload.byteLength ||
    (!payload.truncated && textBytes !== payload.byteLength)
  ) {
    return null
  }
  const text = payload.head
  if (text.length <= PREVIEW_HEAD_CHARS + PREVIEW_TAIL_CHARS + MIN_STORED_TEXT_BYTES) {
    return null
  }
  const preview =
    PREVIEW_TAIL_CHARS > 0
      ? `${sliceAtCodeUnitLimit(text, PREVIEW_HEAD_CHARS)}\n…\n${sliceTailAtCodeUnitLimit(text, PREVIEW_TAIL_CHARS)}`
      : sliceAtCodeUnitLimit(text, PREVIEW_HEAD_CHARS)
  const json = Buffer.from(JSON.stringify(text))
  const frame = zstdCompressSync(json, { params: ZSTD_PARAMS })
  // Small or incompressible text costs more as a blob plus preview than inline.
  if (frame.length + 1 + Buffer.byteLength(preview, 'utf8') > textBytes * 0.8) {
    return null
  }
  const blob = Buffer.allocUnsafe(frame.length + 1)
  blob.writeUInt8(FORMAT_ZSTD_JSON, 0)
  frame.copy(blob, 1)
  const stored: StoredPayload = {
    head: preview,
    byteLength: payload.byteLength,
    digest: payload.digest,
    truncated: true,
    stored: { truncated: payload.truncated, jsonBytes: json.length }
  }
  return { item: withPayload(item, stored), blob }
}

/** The inline preview as a plain truncated payload, for a stored form whose row holds no blob. */
export function journalItemOutputPreview<T extends AgentJournalRenderItem>(item: T): T {
  const payload = bodyPayload(item.body)
  if (!payload || !storedMarker(payload)) {
    return item
  }
  const { head, byteLength, digest } = payload
  return withPayload(item, { head, byteLength, digest, truncated: true })
}

/**
 * The item with its stored text restored on the first read of its output (or patch). A read that
 * never touches it never decodes; sending, saving or comparing the item reads it, so they get it whole.
 */
const lazyRestores = new WeakMap<object, () => void>()

/** Outputs left as getters since the last settle; zero means a reply has nothing to restore. */
let pendingLazyOutputs = 0
let lazyGeneration = 0

/**
 * Restores every lazy output inside `value`, so nothing crossing a worker boundary is a getter and
 * reply sizing sees what is sent. Call it inside the read's snapshot, before it commits. Free unless
 * the read left an output unrestored; lazies it decoded and dropped are never restored.
 */
export function settleJournalLazyOutputs(value: unknown): void {
  if (pendingLazyOutputs === 0) {
    return
  }
  settleReachableLazyOutputs(value, new WeakSet())
  // What the read decoded and dropped stays lazy and stops counting.
  pendingLazyOutputs = 0
  lazyGeneration++
}

function settleReachableLazyOutputs(value: unknown, seen: WeakSet<object>): void {
  if (
    pendingLazyOutputs === 0 ||
    typeof value !== 'object' ||
    value === null ||
    seen.has(value) ||
    ArrayBuffer.isView(value)
  ) {
    return
  }
  seen.add(value)
  // Only tool-call and diff bodies are lazy, and nothing inside one (inputs, outputs) can be.
  if ('kind' in value && (value.kind === 'tool-call' || value.kind === 'diff')) {
    lazyRestores.get(value)?.()
    return
  }
  const children =
    value instanceof Map || value instanceof Set
      ? value.values()
      : Array.isArray(value)
        ? value
        : Object.values(value)
  for (const child of children) {
    settleReachableLazyOutputs(child, seen)
  }
}

export function lazyJournalItemOutput<T extends AgentJournalRenderItem>(
  item: T,
  blob: () => Uint8Array | null
): T {
  const key = item.body.kind === 'tool-call' ? 'output' : item.body.kind === 'diff' ? 'patch' : null
  if (!key || !storedMarker(bodyPayload(item.body))) {
    return item
  }
  const body: T['body'] = { ...item.body }
  pendingLazyOutputs++
  const generation = lazyGeneration
  let pending = true
  const settle = (value: unknown) => {
    if (pending && generation === lazyGeneration) {
      pendingLazyOutputs--
    }
    pending = false
    lazyRestores.delete(body)
    Object.defineProperty(body, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
  }
  const restore = () => {
    const restored = bodyPayload(hydrateJournalItemOutput(item, blob()).body)
    settle(restored)
    return restored
  }
  Object.defineProperty(body, key, {
    enumerable: true,
    configurable: true,
    get: restore,
    set: settle
  })
  lazyRestores.set(body, restore)
  return { ...item, body }
}

/** Unreadable blobs keep the marker, so a rewrite keeps the blob rather than an empty head. */
export function hydrateJournalItemOutput<T extends AgentJournalRenderItem>(
  item: T,
  blob: Uint8Array | null | undefined
): T {
  const result = hydrateJournalItemOutputBounded(item, blob, Number.POSITIVE_INFINITY)
  return result.status === 'hydrated' ? result.item : item
}

export type BoundedStoredOutputHydration<T extends AgentJournalRenderItem> =
  | { status: 'hydrated'; item: T }
  | { status: 'exceeds-bound' }
  | { status: 'unreadable'; item: T }

/**
 * Restores a stored output only if its decompressed JSON fits within `maxJsonBytes`; stops
 * decompression at the bound and returns `exceeds-bound` without inflating the full blob.
 */
export function hydrateJournalItemOutputBounded<T extends AgentJournalRenderItem>(
  item: T,
  blob: Uint8Array | null | undefined,
  maxJsonBytes: number
): BoundedStoredOutputHydration<T> {
  const payload = bodyPayload(item.body)
  const marker = storedMarker(payload)
  if (!payload || !marker) {
    return { status: 'hydrated', item }
  }
  const fullLimit = payload.byteLength * 6 + 64
  const limit = Math.min(fullLimit, maxJsonBytes)
  try {
    if (!blob || blob.length < 2 || blob[0] !== FORMAT_ZSTD_JSON) {
      throw new Error('stored output blob is missing or unknown')
    }
    // JSON escapes spend at most six bytes per UTF-8 byte; the bound caps inflation.
    const json = zstdDecompressSync(blob.subarray(1), {
      maxOutputLength: limit
    })
    const text: unknown = JSON.parse(json.toString('utf8'))
    if (
      typeof text !== 'string' ||
      (!marker.truncated && Buffer.byteLength(text, 'utf8') !== payload.byteLength)
    ) {
      throw new Error('stored output does not match its item')
    }
    return {
      status: 'hydrated',
      item: withPayload(item, {
        head: text,
        byteLength: payload.byteLength,
        digest: payload.digest,
        truncated: marker.truncated
      })
    }
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_BUFFER_TOO_LARGE' &&
      maxJsonBytes < fullLimit
    ) {
      return { status: 'exceeds-bound' }
    }
    console.warn('[agent-session-journal] a saved tool output could not be read', error)
    return { status: 'unreadable', item }
  }
}
