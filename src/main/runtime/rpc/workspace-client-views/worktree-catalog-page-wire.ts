import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from '../../../../shared/json-stream/node-bounded-json-stringify'
import {
  WORKTREE_PS_PAGE_MAX_REQUEST_ID_BYTES,
  type WorktreePsPageErrorCode
} from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import { successResponse } from '../responses/rpc-response'
import { contentSnapshotId } from './content-snapshot-id'
import { worktreeRowsFromBase } from './worktree-catalog-snapshot'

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
export type WorktreePageTerminalReply = WorktreePageEnvelope & {
  page: { done: true; maxBytes: number }
}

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

function freezeWorktreePageEnvelope(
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

function serializeWorktreePageRow(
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

function packWorktreePageRows(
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

const SNAPSHOT_ID_EXAMPLE = contentSnapshotId('')
const HASH_CHARGE = 80

/** Freeze and hash only after the caller reserves this build's retained and temporary data. */
export function prepareWorktreePageStart(args: {
  id: string
  requestId: string
  runtimeId: string
  maxBytes: number
  afterSnapshotId: string | null
  envelope: WorktreePageEnvelope
  rows: readonly unknown[]
  previous?: { snapshotId: string; hashes: readonly string[] }
  charge: (bytes: number) => void
  assertCurrent: () => void
}) {
  const { id, maxBytes, runtimeId, requestId, previous } = args
  const total = args.rows.length
  const pageHead = worktreePageReply(
    { id, snapshotId: SNAPSHOT_ID_EXAMPLE, maxBytes },
    total,
    total,
    []
  )
  // Reserve the extra byte for `done: false` on non-final pages.
  const rowCap = maxBytes - worktreePageReserve(runtimeId, pageHead) - 1
  const frozen = freezeWorktreePageEnvelope(args.envelope, maxBytes, rowCap)
  const firstPageRowCap =
    maxBytes - worktreePageReserve(runtimeId, { ...frozen.value, ...pageHead }) - 1
  const hashCharge = 1024 + total * HASH_CHARGE
  args.charge(frozen.charge + hashCharge + total * 120)
  const rows: string[] = []
  const rowBytes = new Uint32Array(total)
  const hashes: string[] = []
  let retainedCharge = frozen.charge + total * 12
  for (let index = 0; index < total; index += 1) {
    args.assertCurrent()
    const { serialized, byteLength } = serializeWorktreePageRow(
      args.rows[index],
      index,
      maxBytes,
      maxBytes
    )
    const rowCharge = serialized.length * 2
    args.charge(rowCharge)
    retainedCharge += rowCharge
    rows.push(serialized)
    rowBytes[index] = byteLength
    hashes.push(contentSnapshotId(serialized))
  }
  args.assertCurrent()
  const snapshotId = contentSnapshotId(JSON.stringify([frozen.value, hashes]))
  const base = { snapshotId, hashes, charge: hashCharge }
  const page = { done: true as const, maxBytes }
  const terminal: WorktreePageTerminalReply =
    args.afterSnapshotId === snapshotId
      ? { unchanged: true, snapshotId, page }
      : previous && args.afterSnapshotId === previous.snapshotId
        ? {
            ...frozen.value,
            snapshotId,
            baseSnapshotId: previous.snapshotId,
            rowsFromBase: worktreeRowsFromBase(args.rows, hashes, previous.hashes),
            page
          }
        : { ...frozen.value, snapshotId, worktrees: args.rows, page }
  if (fitsWorktreePage(requestId, runtimeId, terminal, maxBytes)) {
    return { kind: 'terminal' as const, terminal, base }
  }
  if (firstPageRowCap < 0) {
    throw new WorktreePageError('page_envelope_too_large', { maxBytes })
  }
  const oversized = rowBytes.findIndex((bytes) => bytes > rowCap)
  if (oversized !== -1) {
    throw new WorktreePageError('page_row_too_large', { index: oversized, maxBytes })
  }
  return {
    kind: 'cursor' as const,
    base,
    envelope: frozen.value,
    rows,
    rowBytes,
    rowCap,
    firstPageRowCap,
    retainedCharge
  }
}

export const WORKTREE_PAGE_MAX_INTERVALS = 1024

export type WorktreePageCursor = {
  readonly id: string
  readonly maxBytes: number
  readonly rowCap: number
  readonly firstPageRowCap: number
  readonly snapshotId: string
  readonly envelope: WorktreePageEnvelope
  readonly rows: readonly string[]
  readonly rowBytes: Uint32Array
  readonly intervals: Map<number, number>
  nextOffset: number
}

export function serveWorktreePageCursor(
  cursor: WorktreePageCursor,
  start: number,
  requestId: string,
  runtimeId: string
): WorktreePageReply {
  const total = cursor.rows.length
  const known = cursor.intervals.get(start)
  if (known === undefined && cursor.intervals.size >= WORKTREE_PAGE_MAX_INTERVALS) {
    throw new WorktreePageError('page_limit_capacity', { total })
  }
  const rowCap = start === 0 ? cursor.firstPageRowCap : cursor.rowCap
  const end = known ?? packWorktreePageRows(cursor.rowBytes, start, rowCap, cursor.maxBytes)
  const reply = worktreePageReply(
    cursor,
    total,
    end,
    cursor.rows.slice(start, end).map((row) => JSON.parse(row)),
    start === 0 ? cursor.envelope : undefined
  )
  // The packing reserve covers the widest id; this checks the bytes actually sent.
  if (!fitsWorktreePage(requestId, runtimeId, reply, cursor.maxBytes)) {
    throw new WorktreePageError('page_bound_internal')
  }
  if (known === undefined) {
    cursor.intervals.set(start, end)
    cursor.nextOffset = end
  }
  return reply
}
