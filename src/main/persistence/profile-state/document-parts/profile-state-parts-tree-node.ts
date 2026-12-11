/** One stored part: its canonical JSON text and that text's hash. */
export type PartsLeaf = { readonly payload: string; readonly hash: string }

/** An object above the split depth; children keep native JSON key order. */
export type PartsNode = {
  children: Record<string, PartsNode | PartsLeaf>
  /** Cached `Object.keys(children)` for indexed checkpoint resume; cleared on structural key edits. */
  keys?: string[]
}

export function isPartsNode(entry: PartsNode | PartsLeaf): entry is PartsNode {
  return 'children' in entry
}

export function partsNodeKeys(node: PartsNode): readonly string[] {
  return (node.keys ??= Object.keys(node.children))
}
