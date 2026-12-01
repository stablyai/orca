// Claude's resume selection over a compact row index: compaction relinks, the newest ordinary
// leaf, its parent chain, then off-chain fragments of on-chain assistant messages with their
// direct tool results. Rows are number slots and uuids interned ids, never parsed records.

export const OFF_BRANCH = 1
export const NOT_LEAF = 2
export const META = 4
export const TOOL_RESULT = 8
export const TURN = 16

// Per row: offset, length, ordinal, uuid id, parent id, message id, flags.
const STRIDE = 7

type Relink = { anchor: number; uuids: number[] } | { anchor: number; head: number; tail: number }

export function createClaudeBranchIndex() {
  // Uuids and assistant message ids share one id space; the two are never compared.
  const ids = new Map<string, number>()
  let rowOf = new Float64Array(1024)
  let data = new Float64Array(1024 * STRIDE)
  let rows = 0
  const relinks: Relink[] = []
  const id = (key: string | null): number => {
    if (key === null) {
      return -1
    }
    let value = ids.get(key)
    if (value === undefined) {
      value = ids.size
      ids.set(key, value)
      rowOf = grown(rowOf, ids.size)
    }
    return value
  }
  return {
    add(row: number[], uuid: string, parent: string | null, message: string | null, flags: number) {
      const node = id(uuid)
      // A repeated uuid resolves to its newest row, as Claude's own map does.
      data = grown(data, (rows + 1) * STRIDE)
      data.set([row[0], row[1], row[2], node, id(parent), id(message), flags], rows * STRIDE)
      rowOf[node] = ++rows
    },
    relink(anchor: string, kept: string[] | { head: string; tail: string | null }) {
      relinks.push(
        Array.isArray(kept)
          ? { anchor: id(anchor), uuids: kept.map(id) }
          : { anchor: id(anchor), head: id(kept.head), tail: id(kept.tail) }
      )
    },
    /** Selected rows, oldest first, as `[offset, length, ordinal]` triples. */
    select(): Float64Array {
      const selected = selectBranch(data.subarray(0, rows * STRIDE), rowOf, relinks)
      const out = new Float64Array(selected.length * 3)
      selected.forEach((row, at) => out.set(data.subarray(row * STRIDE, row * STRIDE + 3), at * 3))
      return out
    }
  }
}

function selectBranch(data: Float64Array, rowOf: Float64Array, relinks: Relink[]): number[] {
  const rows = data.length / STRIDE
  const node = (row: number) => data[row * STRIDE + 3]
  const parentId = (row: number) => data[row * STRIDE + 4]
  const message = (row: number) => data[row * STRIDE + 5]
  const flags = (row: number) => data[row * STRIDE + 6]
  // rowOf holds row + 1; 0 means the id names no row.
  const rowFor = (id: number) => (id < 0 ? -1 : rowOf[id] - 1)
  const parentRow = (row: number) => rowFor(parentId(row))
  const live = (row: number) => rowFor(node(row)) === row
  // Marks over ids, so whole-file passes allocate no per-row objects.
  const marks = () => new Uint8Array(rowOf.length)

  const childrenOf = new Map(relinks.map((relink) => [relink.anchor, new Set<number>()]))
  for (let row = 0; row < rows; row++) {
    if (live(row)) {
      childrenOf.get(parentId(row))?.add(row)
    }
  }
  const setParent = (row: number, parent: number) => {
    childrenOf.get(parentId(row))?.delete(row)
    data[row * STRIDE + 4] = parent
    childrenOf.get(parent)?.add(row)
  }
  for (const relink of relinks) {
    let last = relink.anchor
    let keep: number
    if ('uuids' in relink) {
      if (relink.uuids.length === 0 || relink.uuids.some((id) => rowFor(id) < 0)) {
        continue
      }
      for (const id of relink.uuids) {
        setParent(rowFor(id), last)
        last = id
      }
      keep = relink.uuids[0]
    } else {
      if (rowFor(relink.head) >= 0) {
        setParent(rowFor(relink.head), relink.anchor)
      }
      last = relink.tail
      keep = relink.head
    }
    for (const child of last < 0 ? [] : [...childrenOf.get(relink.anchor)!]) {
      if (node(child) !== keep) {
        setParent(child, last)
      }
    }
  }

  // Nearest user/assistant row at or above each row, memoized: -2 unknown, -1 none.
  const reach = new Int32Array(rows).fill(-2)
  const nearestTurn = (start: number): number => {
    const path = new Set<number>()
    let row = start
    while (row >= 0 && reach[row] === -2 && !path.has(row) && !(flags(row) & TURN)) {
      path.add(row)
      row = parentRow(row)
    }
    const found = row < 0 || path.has(row) ? -1 : reach[row] === -2 ? row : reach[row]
    for (const visited of path) {
      reach[visited] = found
    }
    return found
  }
  const ordinary = (row: number) => live(row) && (flags(row) & (OFF_BRANCH | NOT_LEAF)) === 0
  const ordinaryParents = marks()
  const parents = marks()
  for (let row = 0; row < rows; row++) {
    if (live(row) && parentId(row) >= 0) {
      parents[parentId(row)] = 1
      ordinaryParents[parentId(row)] ||= ordinary(row) ? 1 : 0
    }
  }
  let turn = -1
  for (let row = rows - 1; row >= 0 && turn < 0; row--) {
    turn = ordinary(row) && !ordinaryParents[node(row)] ? nearestTurn(row) : -1
  }
  // No ordinary leaf reaches a turn: take the newest turn any leaf reaches, preferring main ones.
  if (turn < 0) {
    let fallback = -1
    for (let row = 0; row < rows; row++) {
      const found = live(row) && !parents[node(row)] ? nearestTurn(row) : -1
      fallback = Math.max(fallback, found)
      if (found >= 0 && (flags(found) & (OFF_BRANCH | META)) === 0) {
        turn = Math.max(turn, found)
      }
    }
    turn = turn < 0 ? fallback : turn
  }

  const onChain = new Uint8Array(rows)
  const chain: number[] = []
  for (let row = turn; row >= 0 && !onChain[row]; row = parentRow(row)) {
    chain.push(row)
    onChain[row] = 1
  }
  chain.reverse()

  // Parallel tool calls split one assistant message over sibling rows with one on chain; recover
  // the others and every fragment's direct tool results, after the message's last on-chain row.
  const lastOnChain = new Float64Array(rowOf.length)
  for (const row of chain) {
    if (message(row) >= 0) {
      lastOnChain[message(row)] = row + 1
    }
  }
  const fragment = (row: number) => row >= 0 && message(row) >= 0 && lastOnChain[message(row)] > 0
  const recovered = new Map<number, { fragments: number[]; results: number[] }>()
  for (let row = 0; row < rows; row++) {
    const owner = fragment(row)
      ? row
      : flags(row) & TOOL_RESULT && fragment(parentRow(row))
        ? parentRow(row)
        : -1
    if (owner < 0 || onChain[row] || !live(row)) {
      continue
    }
    const anchor = lastOnChain[message(owner)] - 1
    const group = recovered.get(anchor) ?? { fragments: [], results: [] }
    recovered.set(anchor, group)
    ;(owner === row ? group.fragments : group.results).push(row)
  }
  const selected: number[] = []
  for (const row of chain) {
    const group = recovered.get(row)
    for (const pick of group ? [row, ...group.fragments, ...group.results] : [row]) {
      if ((flags(pick) & OFF_BRANCH) === 0) {
        selected.push(pick)
      }
    }
  }
  return selected
}

function grown(array: Float64Array<ArrayBuffer>, length: number): Float64Array<ArrayBuffer> {
  if (length <= array.length) {
    return array
  }
  const next = new Float64Array(Math.max(length, array.length * 2))
  next.set(array)
  return next
}
