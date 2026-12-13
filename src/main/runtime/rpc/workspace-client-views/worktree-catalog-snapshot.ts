import { isDeepStrictEqual } from 'node:util'
import { contentSnapshotId } from './content-snapshot-id'
// Any catalog of opaque rows: the desktop's own worktree.ps rows or a paired server's.
type Catalog = { worktrees: unknown[] }

export type WorktreeCatalogSnapshotReply<Result extends Catalog> =
  | (Result & { snapshotId: string })
  | { unchanged: true; snapshotId: string }
  | (Omit<Result, 'worktrees'> & {
      snapshotId: string
      baseSnapshotId: string
      rowsFromBase: (number | Result['worktrees'][number])[]
    })

// Why: home, the host screen and other phones each poll their own base; 16 covers them without holding rows.
const RECENT_SNAPSHOT_LIMIT = 16

// Row hashes only, never row content: eviction costs one full reply, never correctness.
const recentRowHashes = new Map<string, readonly string[]>()

type CachedSnapshot = {
  snapshotId: string
  envelope: Record<string, unknown>
  rows: readonly unknown[]
  rowHashes: readonly string[]
  // The rows as handed in, kept only when the caller vouches for their identity.
  sources?: readonly unknown[]
  // Per-row immutable tokens, kept only when the caller supplies `rowToken`.
  rowTokens?: (number | string | undefined)[]
}

type RowHashMemoEntry = {
  row: unknown
  hash: string
  source?: unknown
  token?: number | string
}

function cloneForCache<T>(value: T): { ok: true; value: T } | { ok: false } {
  if (typeof value !== 'object' || value === null) {
    return { ok: true, value }
  }
  try {
    return { ok: true, value: structuredClone(value) }
  } catch {
    return { ok: false }
  }
}

function cloneEnvelope(
  result: Catalog
): { ok: true; value: Record<string, unknown> } | { ok: false } {
  const envelope: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(result)) {
    if (key === 'worktrees') {
      continue
    }
    const cloned = cloneForCache(value)
    if (!cloned.ok) {
      return cloned
    }
    envelope[key] = cloned.value
  }
  return { ok: true, value: envelope }
}

function sameEnvelope(result: Catalog, cachedEnvelope: Record<string, unknown>): boolean {
  const cachedKeys = Object.keys(cachedEnvelope)
  let extraCount = 0
  for (const [key, value] of Object.entries(result)) {
    if (key === 'worktrees') {
      continue
    }
    extraCount += 1
    if (!Object.hasOwn(cachedEnvelope, key) || !isDeepStrictEqual(value, cachedEnvelope[key])) {
      return false
    }
  }
  return extraCount === cachedKeys.length
}

/**
 * One catalog's row hashes and last snapshot identity from its last reply. Rows arrive as new
 * objects on every fetch, so equal rows reuse their hash (a one-row change hashes one row, not
 * all) and an unchanged catalog reuses its snapshot id without serializing or hashing.
 */
export class WorktreeCatalogRowHashes {
  private byId = new Map<string, RowHashMemoEntry>()
  private lastSnapshot: CachedSnapshot | null = null

  /**
   * `trustRowIdentity`: the caller never mutates a row after handing it in, so a row handed in again
   * as the same object is unchanged and skips the deep compare. Rows are still cloned for the cache.
   * `rowToken`: returns a caller-vouched immutable token for a row (or `undefined` to fall back to
   * deep comparison); two defined equal tokens prove the row is unchanged without comparing fields.
   */
  constructor(
    private readonly options: {
      trustRowIdentity?: true
      rowToken?: (row: unknown) => number | string | undefined
    } = {}
  ) {}

  hash(rows: readonly unknown[]): string[] {
    const { rowHashes } = this.hashRows(rows, 0, -1)
    this.lastSnapshot = null
    return rowHashes
  }

  identify(result: Catalog): { snapshotId: string; rowHashes: readonly string[] } {
    const rows = result.worktrees
    const len = rows.length
    const prevSnapshot = this.lastSnapshot
    const sources = this.options.trustRowIdentity ? rows : undefined
    let matchedPrefix = 0
    let prepassMismatchIndex = -1
    if (prevSnapshot !== null && prevSnapshot.rows.length === len) {
      while (matchedPrefix < len) {
        const row = rows[matchedPrefix]
        const token = this.options.rowToken?.(row)
        if (!this.matchesAt(prevSnapshot, matchedPrefix, row, token)) {
          prepassMismatchIndex = matchedPrefix
          break
        }
        if (
          prevSnapshot.rowTokens &&
          token !== undefined &&
          prevSnapshot.rowTokens[matchedPrefix] !== token
        ) {
          prevSnapshot.rowTokens[matchedPrefix] = token
        }
        matchedPrefix += 1
      }
      if (matchedPrefix === len && sameEnvelope(result, prevSnapshot.envelope)) {
        prevSnapshot.sources = sources
        return { snapshotId: prevSnapshot.snapshotId, rowHashes: prevSnapshot.rowHashes }
      }
    }
    const { rowHashes, cachedRows, rowTokens, cacheableRows } = this.hashRows(
      rows,
      matchedPrefix,
      prepassMismatchIndex
    )
    const snapshotId = contentSnapshotId(JSON.stringify({ ...result, worktrees: rowHashes }))
    const envelope = cacheableRows ? cloneEnvelope(result) : { ok: false as const }
    this.lastSnapshot = envelope.ok
      ? { snapshotId, envelope: envelope.value, rows: cachedRows, rowHashes, sources, rowTokens }
      : null
    return { snapshotId, rowHashes }
  }

  private matchesAt(
    prev: CachedSnapshot,
    index: number,
    row: unknown,
    token: number | string | undefined
  ): boolean {
    return (
      (this.options.trustRowIdentity === true &&
        typeof row === 'object' &&
        row !== null &&
        prev.sources?.[index] === row) ||
      (token !== undefined && prev.rowTokens?.[index] === token) ||
      isDeepStrictEqual(prev.rows[index], row)
    )
  }

  private hashRows(rows: readonly unknown[], matchedPrefix: number, prepassMismatchIndex: number) {
    const prevSnapshot = this.lastSnapshot
    const len = rows.length
    let cacheableRows = true
    const next = new Map<string, RowHashMemoEntry>()
    const trustIdentity = this.options.trustRowIdentity === true
    const rowToken = this.options.rowToken
    const cachedRows: unknown[] = []
    const rowHashes: string[] = []
    const rowTokens: (number | string | undefined)[] | undefined = rowToken ? [] : undefined
    const record = (
      index: number,
      row: unknown,
      id: string | undefined,
      cachedRow: unknown,
      hash: string,
      token: number | string | undefined
    ): void => {
      cachedRows[index] = cachedRow
      rowHashes[index] = hash
      if (id !== undefined && !next.has(id)) {
        next.set(id, { row: cachedRow, hash, source: trustIdentity ? row : undefined, token })
      }
    }
    const idOf = (row: unknown): string | undefined =>
      typeof row === 'object' &&
      row !== null &&
      'worktreeId' in row &&
      typeof row.worktreeId === 'string'
        ? row.worktreeId
        : undefined

    for (let index = 0; index < matchedPrefix; index += 1) {
      const row = rows[index]
      const token = rowToken?.(row)
      if (rowTokens) {
        rowTokens[index] = token
      }
      record(
        index,
        row,
        idOf(row),
        prevSnapshot!.rows[index],
        prevSnapshot!.rowHashes[index]!,
        token
      )
    }

    for (let index = matchedPrefix; index < len; index += 1) {
      const row = rows[index]
      const id = idOf(row)
      const token = rowToken?.(row)
      if (rowTokens) {
        rowTokens[index] = token
      }
      const hasPrevAtIndex = prevSnapshot !== null && index < prevSnapshot.rows.length
      const prevAtIndex = hasPrevAtIndex ? prevSnapshot.rows[index] : undefined
      if (
        index !== prepassMismatchIndex &&
        hasPrevAtIndex &&
        this.matchesAt(prevSnapshot, index, row, token)
      ) {
        record(index, row, id, prevAtIndex, prevSnapshot.rowHashes[index]!, token)
        continue
      }
      const last = id !== undefined ? this.byId.get(id) : undefined
      if (
        last &&
        (!hasPrevAtIndex || last.row !== prevAtIndex) &&
        ((last.source !== undefined && last.source === row) ||
          (token !== undefined && last.token === token) ||
          isDeepStrictEqual(last.row, row))
      ) {
        record(index, row, id, last.row, last.hash, token)
        continue
      }
      const hash = contentSnapshotId(JSON.stringify(row))
      const cloned = cloneForCache(row)
      if (cloned.ok) {
        record(index, row, id, cloned.value, hash, token)
      } else {
        cacheableRows = false
        rowHashes[index] = hash
      }
    }
    // Only the latest reply's rows are kept, so a removed row is not held.
    this.byId = next
    return { rowHashes, cachedRows, rowTokens, cacheableRows }
  }
}

const defaultCatalogRowHashes = new WorktreeCatalogRowHashes()

function identify(
  result: Catalog,
  memo: WorktreeCatalogRowHashes | undefined
): {
  snapshotId: string
  rowHashes: readonly string[]
} {
  return (memo ?? defaultCatalogRowHashes).identify(result)
}

function remember(snapshotId: string, rowHashes: readonly string[]): void {
  // Delete before set so the entry moves to the newest LRU position.
  recentRowHashes.delete(snapshotId)
  recentRowHashes.set(snapshotId, rowHashes)
  if (recentRowHashes.size > RECENT_SNAPSHOT_LIMIT) {
    const oldest = recentRowHashes.keys().next().value
    if (oldest !== undefined) {
      recentRowHashes.delete(oldest)
    }
  }
}

function rowsFromBase<Row>(
  result: { worktrees: Row[] },
  rowHashes: readonly string[],
  baseRowHashes: readonly string[]
): (number | Row)[] {
  const baseIndexByHash = new Map<string, number>()
  baseRowHashes.forEach((hash, index) => {
    if (!baseIndexByHash.has(hash)) {
      baseIndexByHash.set(hash, index)
    }
  })
  return result.worktrees.map((row, index) => baseIndexByHash.get(rowHashes[index]!) ?? row)
}

export type WorktreeCatalogSnapshotParams = {
  afterSnapshotId?: string | null
  acceptRowDelta?: true
}

// ETag-style content identity survives concurrency, limits and restarts; unchanged is valid exactly when serialized catalogs match.
// Why: callers that send neither field get the byte-exact legacy reply.
export function resolveWorktreeCatalogSnapshot<Result extends Catalog>(
  result: Result,
  params: { afterSnapshotId: string | null; acceptRowDelta?: true },
  rowHashes?: WorktreeCatalogRowHashes
): WorktreeCatalogSnapshotReply<Result>
export function resolveWorktreeCatalogSnapshot<Result extends Catalog>(
  result: Result,
  params: WorktreeCatalogSnapshotParams,
  rowHashes?: WorktreeCatalogRowHashes
): Result | WorktreeCatalogSnapshotReply<Result>
export function resolveWorktreeCatalogSnapshot<Result extends Catalog>(
  result: Result,
  params: WorktreeCatalogSnapshotParams,
  memo?: WorktreeCatalogRowHashes
): Result | WorktreeCatalogSnapshotReply<Result> {
  if (params.afterSnapshotId === undefined && params.acceptRowDelta !== true) {
    return result
  }
  const afterSnapshotId = params.afterSnapshotId ?? null
  const { snapshotId, rowHashes } = identify(result, memo)
  const baseRowHashes =
    params.acceptRowDelta === true && afterSnapshotId !== null
      ? recentRowHashes.get(afterSnapshotId)
      : undefined
  remember(snapshotId, rowHashes)
  if (afterSnapshotId === snapshotId) {
    return { unchanged: true, snapshotId }
  }
  if (afterSnapshotId !== null && baseRowHashes) {
    const { worktrees: _worktrees, ...envelope } = result
    return {
      ...envelope,
      snapshotId,
      baseSnapshotId: afterSnapshotId,
      rowsFromBase: rowsFromBase(result, rowHashes, baseRowHashes)
    }
  }
  return { ...result, snapshotId }
}
