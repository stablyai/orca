import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from '../../../../shared/json-stream/node-bounded-json-stringify'
import {
  WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES,
  type WorktreePsPageErrorCode
} from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import { successResponse } from '../responses/rpc-response'

/** A paging refusal: a fixed message per code and only bounded, allowlisted data. */
export class WorktreePageError extends Error {
  constructor(
    readonly code: WorktreePsPageErrorCode,
    readonly data?: Readonly<{ index?: number; maxBytes?: number; offset?: number; total?: number }>
  ) {
    super(PAGE_ERROR_MESSAGES[code])
    this.name = 'WorktreePageError'
  }
}

const PAGE_ERROR_MESSAGES: Readonly<Record<WorktreePsPageErrorCode, string>> = {
  page_owner_required: 'Paged reads need a paired phone connection.',
  page_busy: 'The host is busy paging another catalog.',
  page_cursor_expired: 'The page cursor expired.',
  page_cursor_mismatch: 'The page offset does not match the cursor.',
  page_row_too_large: 'A workspace is too large for one page.',
  page_envelope_too_large: 'The catalog header is too large for one page.',
  page_catalog_too_large: 'The catalog is too large to page.',
  page_limit_capacity: 'The catalog has too many pages.',
  page_bound_internal: 'A page exceeded its byte budget.',
  page_internal: 'The page could not be built.'
}

// The widest id a page client may send, as JSON: 128 bytes including its quotes.
const WIDEST_ID = '"'.repeat((WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES - 2) / 2)

/** Everything a page reply carries besides its rows, as the start's snapshot reply named it. */
export type WorktreePageEnvelope = Readonly<Record<string, unknown>>

export type WorktreePageReply = Readonly<{
  kind: 'full'
  snapshotId: string
  worktreesPage: unknown[]
  page: Readonly<{ cursor: string; offset: number; total: number; done: boolean; maxBytes: number }>
}> &
  WorktreePageEnvelope

export function worktreePageReply(
  head: { id: string; snapshotId: string; maxBytes: number },
  total: number,
  offset: number,
  worktreesPage: unknown[],
  envelope?: WorktreePageEnvelope
): WorktreePageReply {
  return {
    ...envelope,
    kind: 'full',
    snapshotId: head.snapshotId,
    worktreesPage,
    page: { cursor: head.id, offset, total, done: offset === total, maxBytes: head.maxBytes }
  }
}

export function freezeWorktreePageEnvelope(
  envelope: WorktreePageEnvelope,
  maxBytes: number,
  rowCap: number
): { value: WorktreePageEnvelope; charge: number } {
  try {
    const { serialized } = stringifyJsonWithinByteLimit(envelope, rowCap)
    return { value: JSON.parse(serialized), charge: serialized.length * 2 }
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      throw new WorktreePageError('page_envelope_too_large', { maxBytes })
    }
    throw error
  }
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

export function fitsWorktreePageRequestId(id: string): boolean {
  return (
    id.length <= WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES &&
    utf8Bytes(JSON.stringify(id)) <= WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES
  )
}

/** The exact bytes `JSON.stringify(successResponse(id, {runtimeId}, result))` sends. */
export function worktreePageReserve(runtimeId: string, result: unknown): number {
  return utf8Bytes(JSON.stringify(successResponse(WIDEST_ID, { runtimeId }, result)))
}

/** Whether a whole reply fits one page as `JSON.stringify(successResponse(...))` sends it. */
export function fitsWorktreePage(
  requestId: string,
  runtimeId: string,
  result: unknown,
  maxBytes: number
): boolean {
  try {
    stringifyJsonWithinByteLimit(successResponse(requestId, { runtimeId }, result), maxBytes)
    return true
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      return false
    }
    throw error
  }
}

export function serializeWorktreePageRow(
  row: unknown,
  index: number,
  rowCap: number,
  maxBytes: number
): { serialized: string; byteLength: number } {
  try {
    return stringifyJsonWithinByteLimit(row, rowCap)
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      throw new WorktreePageError('page_row_too_large', { index, maxBytes })
    }
    throw error
  }
}

export function packWorktreePageRows(
  rowBytes: Uint32Array,
  start: number,
  rowCap: number,
  maxBytes: number
): number {
  let used = 0
  let end = start
  while (end < rowBytes.length) {
    const next = rowBytes[end]! + (end > start ? 1 : 0)
    if (used + next > rowCap) {
      break
    }
    used += next
    end += 1
  }
  if (end === start && start < rowBytes.length) {
    throw new WorktreePageError('page_row_too_large', { index: start, maxBytes })
  }
  return end
}
