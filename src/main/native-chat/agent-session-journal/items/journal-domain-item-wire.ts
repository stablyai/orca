import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  agentJournalItemForWireWithJson,
  shortenedAgentJournalItem
} from '../../agent-session-wire/publication/history/agent-session-item-wire-form'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_ITEM_DETAIL_MAX_BYTES } from './journal-item-detail-limit'

export { JOURNAL_ITEM_DETAIL_MAX_BYTES } from './journal-item-detail-limit'

/**
 * Wire version for compressed `wire_blob` rows: `wire_json` is NULL, `wire_bytes` preserves the
 * exact uncompressed wire byte length for header-only page admission, and `wire_blob` stores the
 * single-frame zstd wire JSON so reads never decompress `output_blob`. Older builds treat any
 * version !== AGENT_SESSION_ITEM_WIRE_VERSION as a fallback to deriving from payload/output_blob.
 */
export const JOURNAL_COMPRESSED_WIRE_VERSION = -AGENT_SESSION_ITEM_WIRE_VERSION

// Format 1: one zstd frame over the UTF-8 wire JSON bytes.
const WIRE_BLOB_FORMAT_ZSTD = 1
const WIRE_BLOB_ZSTD_PARAMS = {
  [constants.ZSTD_c_compressionLevel]: 3,
  [constants.ZSTD_c_checksumFlag]: 1
}

/** Compresses `wireJson` into a `wire_blob` when compression saves at least 20%, else null. */
export function compressJournalWireJson(wireJson: string, wireBytes?: number): Buffer | null {
  const raw = Buffer.from(wireJson, 'utf8')
  const expectedBytes = wireBytes ?? raw.length
  if (raw.length < 512) {
    return null
  }
  const frame = zstdCompressSync(raw, { params: WIRE_BLOB_ZSTD_PARAMS })
  if (frame.length + 1 > expectedBytes * 0.8) {
    return null
  }
  const blob = Buffer.allocUnsafe(frame.length + 1)
  blob.writeUInt8(WIRE_BLOB_FORMAT_ZSTD, 0)
  frame.copy(blob, 1)
  return blob
}

/** Decompresses a `wire_blob` back to its exact UTF-8 wire JSON string, or null if corrupt. */
export function decompressJournalWireBlob(
  blob: Uint8Array | null | undefined,
  expectedBytes: number
): string | null {
  if (!blob || blob.length < 2 || blob[0] !== WIRE_BLOB_FORMAT_ZSTD || expectedBytes <= 0) {
    return null
  }
  try {
    const raw = zstdDecompressSync(blob.subarray(1), { maxOutputLength: expectedBytes + 64 })
    if (raw.length !== expectedBytes) {
      return null
    }
    return raw.toString('utf8')
  } catch {
    return null
  }
}

/** Computes the bounded detail item without deriving or compressing a client wire form. */
export function journalDomainItemDetail(
  item: AgentJournalRenderItem,
  payloadJson?: string,
  displayed = item
): AgentJournalRenderItem | null {
  const projected = displayed !== item
  const displayJson = projected ? JSON.stringify(displayed) : (payloadJson ?? JSON.stringify(item))
  const bytes = Buffer.byteLength(displayJson, 'utf8')
  return bytes > JOURNAL_ITEM_DETAIL_MAX_BYTES
    ? shortenedAgentJournalItem(displayed, JOURNAL_ITEM_DETAIL_MAX_BYTES, bytes)
    : displayed
}

export function journalDomainItemWire(
  item: AgentJournalRenderItem,
  payloadJson?: string,
  displayed = item,
  payloadSource?: 'serializedItem'
): {
  wireVersion: number
  wireBytes: number | null
  wireJson: string | null
  wireBlob: Buffer | null
  detailJson: string | null
} {
  const projected = displayed !== item
  const displayJson = projected ? JSON.stringify(displayed) : (payloadJson ?? JSON.stringify(item))
  const bytes = Buffer.byteLength(displayJson, 'utf8')
  const detailJson =
    bytes > JOURNAL_ITEM_DETAIL_MAX_BYTES
      ? JSON.stringify(shortenedAgentJournalItem(displayed, JOURNAL_ITEM_DETAIL_MAX_BYTES, bytes))
      : projected
        ? displayJson
        : null
  if (
    displayed.body.kind !== 'tool-call' &&
    displayed.body.kind !== 'diff' &&
    bytes <= HISTORY_PAGE_CONTENT_BUDGET_BYTES
  ) {
    return {
      wireVersion: AGENT_SESSION_ITEM_WIRE_VERSION,
      wireBytes: projected ? bytes : null,
      wireJson: projected ? displayJson : null,
      wireBlob: null,
      detailJson
    }
  }
  const { form: sent, json } = agentJournalItemForWireWithJson(
    displayed,
    payloadSource === 'serializedItem' && !projected ? bytes : undefined
  )
  if (!projected && sent.item === item) {
    return {
      wireVersion: AGENT_SESSION_ITEM_WIRE_VERSION,
      wireBytes: null,
      wireJson: null,
      wireBlob: null,
      detailJson
    }
  }
  const wireJson = json ?? JSON.stringify(sent.item)
  if (
    !projected &&
    detailJson === null &&
    (displayed.body.kind === 'tool-call' || displayed.body.kind === 'diff')
  ) {
    const wireBlob = compressJournalWireJson(wireJson, sent.bytes)
    if (wireBlob) {
      return {
        wireVersion: JOURNAL_COMPRESSED_WIRE_VERSION,
        wireBytes: sent.bytes,
        wireJson: null,
        wireBlob,
        detailJson: null
      }
    }
  }
  return {
    wireVersion: AGENT_SESSION_ITEM_WIRE_VERSION,
    wireBytes: sent.bytes,
    wireJson,
    wireBlob: null,
    detailJson
  }
}
