import {
  createClaudeCompactionParents,
  type ClaudeCompactionRelink
} from './journal-claude-compaction-relinks'

// Claude's resume selection over a compact row index: compaction relinks, the newest ordinary
// leaf, its parent chain, then off-chain fragments of on-chain assistant messages with the
// tool results that answer them. Rows are number slots and uuids interned ids, never parsed records.

export const OFF_BRANCH = 1
export const NOT_LEAF = 2
export const META = 4
export const TOOL_RESULT = 8
export const TURN = 16
export const SIDECHAIN = 32

// Per row: offset, length, ordinal, uuid id, parent id, message id, flags, the tool-result row's
// source assistant id and first answered tool id.
const STRIDE = 9

export type ClaudeToolLinks = { uses: string[]; results: string[]; source: string | null }

export function createClaudeBranchIndex() {
  // Uuids and assistant message ids share one id space; the two are never compared.
  const ids = new Map<string, number>()
  let rowOf = new Float64Array(1024)
  let data = new Float64Array(1024 * STRIDE)
  // Tool id to the row that called it, as row + 1; -1 when two messages claim it.
  let toolOwner = new Float64Array(1024)
  const moreResults = new Map<number, number[]>()
  const logicalParents = new Map<number, number>()
  let rows = 0
  const relinks: ClaudeCompactionRelink[] = []
  const id = (key: string | null): number => {
    if (key === null) {
      return -1
    }
    let value = ids.get(key)
    if (value === undefined) {
      value = ids.size
      ids.set(key, value)
      rowOf = grown(rowOf, ids.size)
      toolOwner = grown(toolOwner, ids.size)
    }
    return value
  }
  return {
    add(
      row: number[],
      uuid: string,
      parent: string | null,
      message: string | null,
      flags: number,
      tools: ClaudeToolLinks,
      logicalParent: string | null = null
    ) {
      const node = id(uuid)
      const messageId = id(message)
      const [first, ...rest] = tools.results.map(id)
      data = grown(data, (rows + 1) * STRIDE)
      data.set(
        [row[0], row[1], row[2], node, id(parent), messageId, flags, id(tools.source), first ?? -1],
        rows * STRIDE
      )
      if (rest.length) {
        moreResults.set(rows, rest)
      }
      if (parent === null && logicalParent !== null) {
        logicalParents.set(rows, id(logicalParent))
      }
      for (const use of tools.uses.map(id)) {
        const owner = toolOwner[use] - 1
        const same = owner === -1 || (owner >= 0 && data[owner * STRIDE + 5] === messageId)
        toolOwner[use] = same ? rows + 1 : -1
      }
      // A repeated uuid resolves to its newest row, as Claude's own map does.
      rowOf[node] = ++rows
    },
    relink(
      anchor: string,
      kept: string[] | { head: string; tail: string | null },
      logicalBoundary: string | null
    ) {
      const boundary = { anchor: id(anchor), logicalBoundary: id(logicalBoundary) }
      relinks.push(
        Array.isArray(kept)
          ? { ...boundary, uuids: kept.map(id) }
          : { ...boundary, head: id(kept.head), tail: id(kept.tail) }
      )
    },
    /** Selected rows, oldest first, as `[offset, length, ordinal]` triples. */
    select(firstOversizedOffset = Infinity): Float64Array {
      const selected = selectBranch(
        data.subarray(0, rows * STRIDE),
        rowOf,
        relinks,
        toolOwner,
        moreResults,
        logicalParents,
        firstOversizedOffset
      )
      const out = new Float64Array(selected.length * 3)
      selected.forEach((row, at) => out.set(data.subarray(row * STRIDE, row * STRIDE + 3), at * 3))
      return out
    }
  }
}

function selectBranch(
  data: Float64Array,
  rowOf: Float64Array,
  relinks: ClaudeCompactionRelink[],
  toolOwner: Float64Array,
  moreResults: Map<number, number[]>,
  logicalParents: ReadonlyMap<number, number>,
  firstOversizedOffset: number
): number[] {
  const rows = data.length / STRIDE
  const node = (row: number) => data[row * STRIDE + 3]
  const recordedParentId = (row: number) => data[row * STRIDE + 4]
  const historyParentId = (row: number, parent: number) =>
    parent >= 0 ? parent : (logicalParents.get(row) ?? -1)
  const message = (row: number) => data[row * STRIDE + 5]
  const flags = (row: number) => data[row * STRIDE + 6]
  // rowOf holds row + 1; 0 means the id names no row.
  const rowFor = (id: number) => (id < 0 ? -1 : rowOf[id] - 1)
  const live = (row: number) => rowFor(node(row)) === row
  // Marks over ids, so whole-file passes allocate no per-row objects.
  const marks = () => new Uint8Array(rowOf.length)

  const hasLogicalRelinks = relinks.some((relink) => relink.logicalBoundary >= 0)
  const retainedTails = hasLogicalRelinks ? new Map<number, number>() : undefined
  const parentId = createClaudeCompactionParents(relinks, rowFor, recordedParentId, retainedTails)
  const parentRow = (row: number) => rowFor(parentId(row))
  // Older boundaries can depend on relinks to reach any part of their preserved history.
  const historicalParentId = hasLogicalRelinks
    ? createClaudeCompactionParents(
        relinks.filter((relink) => relink.logicalBoundary < 0),
        rowFor,
        recordedParentId
      )
    : parentId

  // A boundary with recorded ancestry also anchors a branch before its next turn arrives.
  const anchorsBranch = (row: number) =>
    (flags(row) & TURN) !== 0 || (parentId(row) < 0 && logicalParents.has(row))
  // Nearest branch anchor at or above each row, memoized: -2 unknown, -1 none.
  const reach = new Int32Array(rows).fill(-2)
  const nearestAnchor = (start: number): number => {
    const path = new Set<number>()
    let row = start
    while (row >= 0 && reach[row] === -2 && !path.has(row) && !anchorsBranch(row)) {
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
  let anchor = -1
  // Display trailing rows (a command reply, a queued prompt) up to the leaf too.
  let leaf = -1
  for (let row = rows - 1; row >= 0 && anchor < 0; row--) {
    if (!ordinary(row)) {
      continue
    }
    // A compaction can resume an older leaf before Claude writes the next turn.
    const boundary = parentId(row) < 0 && logicalParents.has(row)
    const tail = boundary ? retainedTails?.get(row) : undefined
    const candidate = tail !== undefined && ordinary(tail) ? tail : row
    if (boundary || !ordinaryParents[node(row)]) {
      anchor = nearestAnchor(candidate)
      leaf = anchor < 0 ? -1 : candidate
    }
  }
  // Fall back to the newest anchor any leaf reaches, preferring main ones.
  if (anchor < 0) {
    let fallback = -1
    for (let row = 0; row < rows; row++) {
      const found = live(row) && !parents[node(row)] ? nearestAnchor(row) : -1
      fallback = Math.max(fallback, found)
      if (found >= 0 && (flags(found) & (OFF_BRANCH | META)) === 0) {
        anchor = Math.max(anchor, found)
      }
    }
    anchor = anchor < 0 ? fallback : anchor
  }

  const onChain = new Uint8Array(rows)
  const chain: number[] = []
  for (let row = leaf >= 0 ? leaf : anchor; row >= 0 && !onChain[row]; row = parentRow(row)) {
    chain.push(row)
    onChain[row] = 1
  }
  // Preserved messages can link back to this boundary in the relinked graph.
  const resumedLength = chain.length
  let child = chain[resumedLength - 1] ?? -1
  const ancestor = child >= 0 && parentId(child) < 0 ? (logicalParents.get(child) ?? -1) : -1
  const tail = retainedTails?.get(child)
  const rewound = tail !== undefined && !onChain[tail]
  let overlaps = false
  let historyStart = resumedLength
  for (let next = ancestor; next >= 0;) {
    const row = rowFor(next)
    if (row < 0 && firstOversizedOffset < data[child * STRIDE]) {
      break
    }
    if (row < 0 || onChain[row] === 2) {
      throw new Error('The saved Claude conversation has incomplete compaction history.')
    }
    if (!overlaps && onChain[row] === 1) {
      overlaps = true
      if (rewound) {
        historyStart = chain.length
      }
    }
    chain.push(row)
    onChain[row] = 2
    child = row
    next = historyParentId(row, historicalParentId(row))
  }
  if (overlaps) {
    // A preserved row reached both ways belongs in its original ancestry position.
    let write = 0
    for (let read = 0; read < resumedLength; read++) {
      const row = chain[read]
      if (onChain[row] !== 2) {
        chain[write++] = row
      }
    }
    chain.copyWithin(write, historyStart)
    chain.length -= historyStart - write
  }
  chain.reverse()

  // Parallel tool calls split one assistant message over sibling rows with one on chain. Recover
  // the others, their direct tool results, then results linked by source or tool id that answer
  // a call no kept result answers, after the message's last on-chain row.
  const lastOnChain = new Float64Array(rowOf.length)
  for (const row of chain) {
    if (message(row) >= 0) {
      lastOnChain[message(row)] = row + 1
    }
  }
  const fragment = (row: number) => row >= 0 && message(row) >= 0 && lastOnChain[message(row)] > 0
  const anchorOf = (row: number) => lastOnChain[message(row)] - 1
  const answered = (row: number) => {
    const first = data[row * STRIDE + 8]
    return first < 0 ? [] : [first, ...(moreResults.get(row) ?? [])]
  }
  const caller = (tool: number) => toolOwner[tool] - 1
  const sameSide = (a: number, b: number) => (flags(a) & SIDECHAIN) === (flags(b) & SIDECHAIN)
  const covered = new Set(chain.flatMap(answered))
  type Group = { fragments: number[]; results: number[]; linked: Set<number> }
  const recovered = new Map<number, Group>()
  const groupOf = (anchor: number) => {
    const group = recovered.get(anchor) ?? { fragments: [], results: [], linked: new Set() }
    recovered.set(anchor, group)
    return group
  }
  for (let row = 0; row < rows; row++) {
    if (onChain[row] || !live(row)) {
      continue
    }
    if (fragment(row)) {
      groupOf(anchorOf(row)).fragments.push(row)
      continue
    }
    if (!(flags(row) & TOOL_RESULT)) {
      continue
    }
    if (fragment(parentRow(row))) {
      groupOf(anchorOf(parentRow(row))).results.push(row)
      continue
    }
    const source = rowFor(data[row * STRIDE + 7])
    for (const owner of [source, ...answered(row).map(caller)]) {
      if (fragment(owner) && sameSide(row, owner)) {
        groupOf(anchorOf(owner)).linked.add(row)
      }
    }
  }
  const selected: number[] = []
  for (const row of chain) {
    const group = recovered.get(row)
    const picks = [row]
    if (group) {
      // Group-local additions only: copying the whole-chain set per group is quadratic.
      const done = new Set(group.results.flatMap(answered))
      const answers = (result: number) =>
        answered(result).some(
          (tool) => !covered.has(tool) && !done.has(tool) && message(caller(tool)) === message(row)
        )
      const linked: number[] = []
      for (const result of [...group.linked].sort((x, y) => x - y)) {
        if (!onChain[result] && answers(result)) {
          linked.push(result)
          answered(result).forEach((tool) => done.add(tool))
        }
      }
      picks.push(...group.fragments, ...group.results, ...linked)
      for (const pick of picks) {
        onChain[pick] = 1
      }
    }
    selected.push(...picks.filter((pick) => (flags(pick) & OFF_BRANCH) === 0))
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
