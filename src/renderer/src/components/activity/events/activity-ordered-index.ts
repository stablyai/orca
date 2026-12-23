type Compare<T> = (a: T, b: T) => number
type Node<T> = {
  readonly item: T
  readonly tagged: boolean
  readonly size: number
  readonly taggedCount: number
  readonly height: number
  readonly left: OrderedIndex<T>
  readonly right: OrderedIndex<T>
}

export type OrderedIndex<T> = Node<T> | null

// Path copying keeps prior roots readable by deferred snapshots and rank-boundary diffs.
function node<T>(item: T, tagged: boolean, left: OrderedIndex<T>, right: OrderedIndex<T>): Node<T> {
  return {
    item,
    tagged,
    left,
    right,
    height: 1 + Math.max(left?.height ?? 0, right?.height ?? 0),
    size: 1 + (left?.size ?? 0) + (right?.size ?? 0),
    taggedCount: Number(tagged) + (left?.taggedCount ?? 0) + (right?.taggedCount ?? 0)
  }
}

function balance<T>(root: Node<T>, left: OrderedIndex<T>, right: OrderedIndex<T>): Node<T> {
  const diff = (left?.height ?? 0) - (right?.height ?? 0)
  if (diff > 1 && left) {
    const pivot = left.right
    if (pivot && pivot.height > (left.left?.height ?? 0)) {
      return node(
        pivot.item,
        pivot.tagged,
        node(left.item, left.tagged, left.left, pivot.left),
        node(root.item, root.tagged, pivot.right, right)
      )
    }
    return node(left.item, left.tagged, left.left, node(root.item, root.tagged, pivot, right))
  }
  if (diff < -1 && right) {
    const pivot = right.left
    if (pivot && pivot.height > (right.right?.height ?? 0)) {
      return node(
        pivot.item,
        pivot.tagged,
        node(root.item, root.tagged, left, pivot.left),
        node(right.item, right.tagged, pivot.right, right.right)
      )
    }
    return node(right.item, right.tagged, node(root.item, root.tagged, left, pivot), right.right)
  }
  return node(root.item, root.tagged, left, right)
}

export function insertOrderedNode<T>(
  root: OrderedIndex<T>,
  item: T,
  compare: Compare<T>,
  tagged = false
): Node<T> {
  if (!root) {
    return node(item, tagged, null, null)
  }
  const order = compare(item, root.item)
  if (order === 0) {
    return node(item, tagged, root.left, root.right)
  }
  return order < 0
    ? balance(root, insertOrderedNode(root.left, item, compare, tagged), root.right)
    : balance(root, root.left, insertOrderedNode(root.right, item, compare, tagged))
}

function extractMin<T>(root: Node<T>): [Node<T>, OrderedIndex<T>] {
  if (!root.left) {
    return [root, root.right]
  }
  const [min, left] = extractMin(root.left)
  return [min, balance(root, left, root.right)]
}

export function removeOrderedNode<T>(
  root: OrderedIndex<T>,
  item: T,
  compare: Compare<T>
): OrderedIndex<T> {
  if (!root) {
    return null
  }
  const order = compare(item, root.item)
  if (order < 0) {
    return balance(root, removeOrderedNode(root.left, item, compare), root.right)
  }
  if (order > 0) {
    return balance(root, root.left, removeOrderedNode(root.right, item, compare))
  }
  if (!root.left || !root.right) {
    return root.left ?? root.right
  }
  const [next, right] = extractMin(root.right)
  return balance(next, root.left, right)
}

export function nthOrderedItem<T>(root: OrderedIndex<T>, rank: number): T | null {
  if (!root || rank >= root.size) {
    return null
  }
  const left = root.left?.size ?? 0
  if (rank === left) {
    return root.item
  }
  return rank < left ? nthOrderedItem(root.left, rank) : nthOrderedItem(root.right, rank - left - 1)
}

export function collectOrdered<T>(root: OrderedIndex<T>, out: T[], limit = Infinity): void {
  if (!root || out.length >= limit) {
    return
  }
  collectOrdered(root.left, out, limit)
  if (out.length < limit) {
    out.push(root.item)
    collectOrdered(root.right, out, limit)
  }
}

export function collectFromRank<T>(
  root: OrderedIndex<T>,
  rank: number,
  tagged: boolean,
  out: T[]
): void {
  if (!root || root.size <= rank || root.taggedCount === (tagged ? 0 : root.size)) {
    return
  }
  const left = root.left?.size ?? 0
  collectFromRank(root.left, rank, tagged, out)
  if (left >= rank && root.tagged === tagged) {
    out.push(root.item)
  }
  collectFromRank(root.right, rank - left - 1, tagged, out)
}

/** Items in (lower, upper], including the head at the older of the two cutoffs. */
export function collectOrderedRange<T>(
  root: OrderedIndex<T>,
  lower: T,
  upper: T,
  compare: Compare<T>,
  out: T[]
): void {
  if (!root) {
    return
  }
  const afterLower = compare(root.item, lower) > 0
  const end = compare(root.item, upper)
  if (afterLower) {
    collectOrderedRange(root.left, lower, upper, compare, out)
    if (end <= 0) {
      out.push(root.item)
    }
  }
  if (end < 0) {
    collectOrderedRange(root.right, lower, upper, compare, out)
  }
}
