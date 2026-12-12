const WORKTREE_PS_ROW_IDENTITY_TOKEN = Symbol('worktreePsRowIdentityToken')

type TokenedRow = {
  readonly [WORKTREE_PS_ROW_IDENTITY_TOKEN]?: unknown
}

let nextWorktreePsRowToken = 1

/**
 * Stamps an immutable worktree.ps row with a process-unique monotonic token.
 * Non-enumerable so `{ ...row }`, `JSON.stringify`, `structuredClone`, and `isDeepStrictEqual`
 * never copy or observe it (any clone/edit fails closed to deep comparison).
 */
export function stampImmutableWorktreePsRow<T extends object>(row: T): T {
  const token = nextWorktreePsRowToken
  nextWorktreePsRowToken += 1
  Object.defineProperty(row, WORKTREE_PS_ROW_IDENTITY_TOKEN, {
    value: token,
    enumerable: false,
    writable: false,
    configurable: false
  })
  return row
}

function hasTokenProperty(row: object): row is TokenedRow {
  return WORKTREE_PS_ROW_IDENTITY_TOKEN in row
}

export function readWorktreePsRowToken(row: unknown): number | undefined {
  if (typeof row !== 'object' || row === null || !hasTokenProperty(row)) {
    return undefined
  }
  const token = row[WORKTREE_PS_ROW_IDENTITY_TOKEN]
  return typeof token === 'number' ? token : undefined
}

const sortedWorktreePsArrays = new WeakSet<readonly unknown[]>()

/** Records that `rows` is already ordered by `compareWorktreePs`. */
export function markSortedWorktreePsRows<T extends readonly unknown[]>(rows: T): T {
  sortedWorktreePsArrays.add(rows)
  return rows
}

export function isSortedWorktreePsRows(rows: readonly unknown[]): boolean {
  return sortedWorktreePsArrays.has(rows)
}

/** Propagates the sorted-array mark only when the source array itself carried it. */
export function preserveSortedWorktreePsRows<T extends readonly unknown[]>(
  source: readonly unknown[],
  derived: T
): T {
  if (sortedWorktreePsArrays.has(source)) {
    sortedWorktreePsArrays.add(derived)
  }
  return derived
}
