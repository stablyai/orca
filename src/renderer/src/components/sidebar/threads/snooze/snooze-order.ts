import { compareCodePoints } from '#shared/sidebar-list/sorting/text-order'
import type { SnoozeCandidate as Candidate } from './snooze-candidate'

// Immutable AVL paths let the prior render keep its order and the next reuse unchanged subtrees.
export type SnoozeOrder = {
  item: Candidate
  left: SnoozeOrder
  right: SnoozeOrder
  height: number
} | null

const compare = (a: Candidate, b: Candidate) =>
  a.until - b.until || compareCodePoints(a.thread.paneKey, b.thread.paneKey)

const height = (tree: SnoozeOrder) => tree?.height ?? 0

function node(item: Candidate, left: SnoozeOrder, right: SnoozeOrder) {
  return { item, left, right, height: 1 + Math.max(height(left), height(right)) }
}

export function orderSnoozes(items: Candidate[]): SnoozeOrder {
  items.sort(compare)
  function build(start: number, end: number): SnoozeOrder {
    if (start === end) {
      return null
    }
    const mid = (start + end) >>> 1
    return node(items[mid], build(start, mid), build(mid + 1, end))
  }
  return build(0, items.length)
}

function balance(item: Candidate, left: SnoozeOrder, right: SnoozeOrder): SnoozeOrder {
  if (left && left.height > height(right) + 1) {
    const inner = left.right
    if (inner && inner.height > height(left.left)) {
      return node(
        inner.item,
        node(left.item, left.left, inner.left),
        node(item, inner.right, right)
      )
    }
    return node(left.item, left.left, node(item, inner, right))
  }
  if (right && right.height > height(left) + 1) {
    const inner = right.left
    if (inner && inner.height > height(right.right)) {
      return node(
        inner.item,
        node(item, left, inner.left),
        node(right.item, inner.right, right.right)
      )
    }
    return node(right.item, node(item, left, inner), right.right)
  }
  return node(item, left, right)
}

export function firstSnooze(tree: SnoozeOrder) {
  let first = tree
  while (first?.left) {
    first = first.left
  }
  return first?.item
}

export function editSnooze(tree: SnoozeOrder, item: Candidate, remove: boolean): SnoozeOrder {
  if (!tree) {
    return remove ? null : node(item, null, null)
  }
  const { left, right } = tree
  const order = compare(item, tree.item)
  if (order < 0) {
    return balance(tree.item, editSnooze(left, item, remove), right)
  }
  if (order > 0) {
    return balance(tree.item, left, editSnooze(right, item, remove))
  }
  if (!remove) {
    return node(item, left, right)
  }
  const successor = firstSnooze(right)
  return left && successor
    ? balance(successor, left, editSnooze(right, successor, true))
    : (left ?? right)
}

export function visitSnoozes(tree: SnoozeOrder, visit: (item: Candidate) => boolean): boolean {
  return (
    !tree || (visitSnoozes(tree.left, visit) && visit(tree.item) && visitSnoozes(tree.right, visit))
  )
}
