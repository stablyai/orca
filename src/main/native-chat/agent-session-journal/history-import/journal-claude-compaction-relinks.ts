export type ClaudeCompactionRelink = { anchor: number; logicalBoundary: number } & (
  | { uuids: number[] }
  | { head: number; tail: number }
)

export function createClaudeCompactionParents(
  relinks: ClaudeCompactionRelink[],
  rowFor: (id: number) => number,
  recordedParentId: (row: number) => number,
  retainedTails?: Map<number, number>
): (row: number) => number {
  if (relinks.length === 0) {
    return recordedParentId
  }

  const explicitParents = new Map<number, number>()
  const redirectedParents = new Map<number, number>()
  const parentAfter = (id: number) => redirectedParents.get(id) ?? id
  const assign = (id: number, parent: number) => {
    const row = rowFor(id)
    if (!explicitParents.has(row)) {
      explicitParents.set(row, parentAfter(parent))
    }
  }

  // Compose later redirects first so each anchor can move all of its children in one step.
  for (let at = relinks.length - 1; at >= 0; at--) {
    const relink = relinks[at]
    const { anchor } = relink
    let tail: number
    if ('uuids' in relink) {
      const { uuids } = relink
      const last = uuids.at(-1)
      if (last === undefined || uuids.some((id) => rowFor(id) < 0)) {
        continue
      }
      tail = last
      const head = uuids[0]
      for (let keep = uuids.length - 1; keep >= 0; keep--) {
        const id = uuids[keep]
        const parent = keep === 0 ? anchor : uuids[keep - 1]
        // The first preserved row is the only child exempt from this relink's redirect.
        assign(id, id !== head && parent === anchor ? tail : parent)
      }
    } else {
      if (rowFor(relink.head) < 0 || rowFor(relink.tail) < 0) {
        continue
      }
      tail = relink.tail
      assign(relink.head, anchor)
    }
    redirectedParents.set(anchor, parentAfter(tail))
    if (retainedTails && relink.logicalBoundary >= 0) {
      const boundary = rowFor(relink.logicalBoundary)
      const summary = rowFor(anchor)
      if (
        summary >= 0 &&
        recordedParentId(summary) === relink.logicalBoundary &&
        !retainedTails.has(boundary)
      ) {
        retainedTails.set(boundary, rowFor(tail))
      }
    }
  }

  return (row) => explicitParents.get(row) ?? parentAfter(recordedParentId(row))
}
