export type ClaudeCompactionRelink = { anchor: number; hasLogicalParent: boolean } & (
  | { uuids: number[] }
  | { head: number; tail: number }
)

export function applyClaudeCompactionRelinks(
  relinks: ClaudeCompactionRelink[],
  rows: number,
  rowFor: (id: number) => number,
  node: (row: number) => number,
  live: (row: number) => boolean,
  parentId: (row: number) => number,
  writeParent: (row: number, parent: number) => void
): void {
  if (relinks.length === 0) {
    return
  }
  const childrenOf = new Map(relinks.map((relink) => [relink.anchor, new Set<number>()]))
  for (let row = 0; row < rows; row++) {
    if (live(row)) {
      childrenOf.get(parentId(row))?.add(row)
    }
  }
  const setParent = (row: number, parent: number) => {
    childrenOf.get(parentId(row))?.delete(row)
    writeParent(row, parent)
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
      // A segment whose ends were not indexed would splice the chain to a missing row.
      if (rowFor(relink.head) < 0 || rowFor(relink.tail) < 0) {
        continue
      }
      setParent(rowFor(relink.head), relink.anchor)
      last = relink.tail
      keep = relink.head
    }
    // Snapshot: reparenting edits this set.
    for (const child of Array.from(childrenOf.get(relink.anchor)!)) {
      if (node(child) !== keep) {
        setParent(child, last)
      }
    }
  }
}
