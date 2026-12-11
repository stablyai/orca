import {
  PROFILE_STATE_PART_INTERIOR_STEP,
  PROFILE_STATE_PART_ORDINAL_GAP
} from './profile-state-document-part-ordinals'
import type { StoredPartRow } from './profile-state-document-parts-storage'
import {
  isPartsNode,
  partsNodeKeys,
  type PartsLeaf,
  type PartsNode
} from './profile-state-parts-tree-node'

/** A new nested (depth >= 2) leaf appended at the end of an existing non-empty parent node. */
export type PartsTreeNestedAppend = {
  readonly key: string
  leaf: PartsLeaf
  /** Part key of the leaf immediately before this key in document order. */
  readonly afterKey: string
  /** Part key of the first leaf after this key's parent subtree, or undefined at the tail of root. */
  readonly beforeKey: string | undefined
}

function leafPartKeyAtEdge(
  entry: PartsNode | PartsLeaf,
  path: readonly string[],
  edge: 'first' | 'last'
): string | undefined {
  let current: PartsNode | PartsLeaf = entry
  const fullPath = [...path]
  while (isPartsNode(current)) {
    const keys = partsNodeKeys(current)
    if (keys.length === 0) {
      return undefined
    }
    const key = edge === 'first' ? keys[0]! : keys.at(-1)!
    fullPath.push(key)
    current = current.children[key]!
  }
  return JSON.stringify(fullPath)
}

function nextLeafPartKeyAfter(
  root: PartsNode,
  parentPath: readonly string[]
): { found: true; key: string | undefined } | { found: false } {
  const ancestors: { node: PartsNode; path: string[]; childIndex: number }[] = []
  let current = root
  const prefix: string[] = []
  for (const segment of parentPath) {
    const keys = partsNodeKeys(current)
    const childIndex = keys.indexOf(segment)
    if (childIndex === -1) {
      return { found: false }
    }
    ancestors.push({ node: current, path: [...prefix], childIndex })
    const next = current.children[segment]!
    if (!isPartsNode(next)) {
      return { found: false }
    }
    prefix.push(segment)
    current = next
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const { node, path, childIndex } = ancestors[i]!
    const keys = partsNodeKeys(node)
    for (let siblingIndex = childIndex + 1; siblingIndex < keys.length; siblingIndex++) {
      const siblingKey = keys[siblingIndex]!
      const key = leafPartKeyAtEdge(node.children[siblingKey]!, [...path, siblingKey], 'first')
      return key !== undefined ? { found: true, key } : { found: false }
    }
  }
  return { found: true, key: undefined }
}

/** Preceding and following leaf keys for a new leaf appended to `parent` at `parentPath`. */
export function resolveNestedAppendAnchor(
  root: PartsNode,
  parent: PartsNode,
  parentPath: readonly string[]
): { afterKey: string; beforeKey: string | undefined } | undefined {
  const parentKeys = partsNodeKeys(parent)
  if (parentKeys.length === 0) {
    return undefined
  }
  const prevLastKey = parentKeys.at(-1)!
  const afterKey = leafPartKeyAtEdge(
    parent.children[prevLastKey]!,
    [...parentPath, prevLastKey],
    'last'
  )
  if (afterKey === undefined) {
    return undefined
  }
  const nextSibling = nextLeafPartKeyAfter(root, parentPath)
  return nextSibling.found ? { afterKey, beforeKey: nextSibling.key } : undefined
}

/** Precomputes strictly ordered ordinals for nested leaf appends; undefined falls back to rebalance. */
export function planNestedAppendOrdinals(
  rows: ReadonlyMap<string, StoredPartRow>,
  nestedAppends: readonly PartsTreeNestedAppend[],
  initialMaxOrdinal: number
): { ordinals: number[]; maxOrdinal: number } | undefined {
  const remainingByBeforeKey = new Map<string, number>()
  for (const entry of nestedAppends) {
    if (entry.beforeKey !== undefined) {
      remainingByBeforeKey.set(
        entry.beforeKey,
        (remainingByBeforeKey.get(entry.beforeKey) ?? 0) + 1
      )
    }
  }
  const assigned = new Map<string, number>()
  const ordinals: number[] = []
  let maxOrdinal = initialMaxOrdinal
  for (let i = 0; i < nestedAppends.length; i++) {
    const entry = nestedAppends[i]!
    if (rows.has(entry.key) || assigned.has(entry.key)) {
      return undefined
    }
    const low = assigned.get(entry.afterKey) ?? rows.get(entry.afterKey)?.ordinal
    if (low === undefined) {
      return undefined
    }
    let ordinal: number
    if (entry.beforeKey === undefined) {
      maxOrdinal += PROFILE_STATE_PART_ORDINAL_GAP
      if (!Number.isSafeInteger(maxOrdinal) || maxOrdinal <= low) {
        return undefined
      }
      ordinal = maxOrdinal
    } else {
      const high = rows.get(entry.beforeKey)?.ordinal
      if (high === undefined || high - low < 2) {
        return undefined
      }
      const remainingSameGap = remainingByBeforeKey.get(entry.beforeKey)!
      remainingByBeforeKey.set(entry.beforeKey, remainingSameGap - 1)
      const step = Math.min(
        PROFILE_STATE_PART_INTERIOR_STEP,
        Math.floor((high - low) / (remainingSameGap + 1))
      )
      if (step < 1) {
        return undefined
      }
      ordinal = low + step
    }
    assigned.set(entry.key, ordinal)
    ordinals.push(ordinal)
  }
  return { ordinals, maxOrdinal }
}
