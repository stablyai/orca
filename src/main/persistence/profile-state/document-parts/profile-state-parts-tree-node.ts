const PARTS_HASH_CHUNK_SHIFT = 6
/** Number of leaf entries grouped into one cached UTF-8 Buffer chunk (aligned with MIN_CHECKPOINT_STRIDE). */
export const PARTS_HASH_CHUNK_KEYS = 1 << PARTS_HASH_CHUNK_SHIFT

/** One stored part: its canonical JSON text and that text's hash. */
export type PartsLeaf = { readonly payload: string; readonly hash: string }

/** An object above the split depth; children keep native JSON key order. */
export type PartsNode = {
  children: Record<string, PartsNode | PartsLeaf>
  /** Cached `Object.keys(children)` for indexed checkpoint resume; cleared on structural key edits. */
  keys?: string[]
  /** True once verified that every direct child is a `PartsLeaf` (never a nested `PartsNode`). */
  flatLeaves?: boolean
  /** Cached UTF-8 JSON bytes for chunks of `PARTS_HASH_CHUNK_KEYS` leaf entries inside flat containers. */
  chunkBuffers?: (Buffer | undefined)[]
  /** Key -> index in `keys` for O(1) single-chunk invalidation on in-place leaf updates. */
  keyIndex?: Map<string, number>
}

export function isPartsNode(entry: PartsNode | PartsLeaf): entry is PartsNode {
  return 'children' in entry
}

export function partsNodeKeys(node: PartsNode): readonly string[] {
  return (node.keys ??= Object.keys(node.children))
}

/** True iff every direct child of `node` is a `PartsLeaf`, memoized on `node.flatLeaves`. */
export function isFlatLeafPartsNode(node: PartsNode, keys: readonly string[]): boolean {
  if (node.flatLeaves !== undefined) {
    return node.flatLeaves
  }
  for (let i = 0; i < keys.length; i++) {
    if (isPartsNode(node.children[keys[i]!]!)) {
      node.flatLeaves = false
      return false
    }
  }
  node.flatLeaves = true
  return true
}

function flatLeaf(node: PartsNode, key: string): PartsLeaf {
  const child = node.children[key]!
  if (isPartsNode(child)) {
    throw new Error('Expected flat leaf entry in cached chunk')
  }
  return child
}

/** Builds the exact UTF-8 JSON fragment for leaf entries `[start, end)` of a flat container. */
export function buildFlatLeafChunkBuffer(
  node: PartsNode,
  keys: readonly string[],
  start: number,
  end: number
): Buffer {
  let text = ''
  for (let i = start; i < end; i++) {
    const key = keys[i]!
    const child = flatLeaf(node, key)
    text +=
      i > 0 ? `,${JSON.stringify(key)}:${child.payload}` : `${JSON.stringify(key)}:${child.payload}`
  }
  if (text.length < 1024 * 1024) {
    return Buffer.from(text, 'utf8')
  }
  // Avoid flattening megabytes of JSON into a single, potentially two-byte string.
  const fragments: string[] = []
  let bytes = 0
  for (let i = start; i < end; i++) {
    const key = keys[i]!
    const { payload } = flatLeaf(node, key)
    const prefix = `${i > 0 ? ',' : ''}${JSON.stringify(key)}:`
    fragments.push(prefix, payload)
    bytes += Buffer.byteLength(prefix) + Buffer.byteLength(payload)
  }
  const result = Buffer.alloc(bytes)
  let offset = 0
  for (const fragment of fragments) {
    offset += result.write(fragment, offset, 'utf8')
  }
  if (offset !== bytes) {
    throw new Error('Incomplete JSON chunk')
  }
  return result
}

export function ensurePartsNodeKeyIndex(node: PartsNode, keys: readonly string[]): void {
  if (node.keyIndex) {
    return
  }
  const index = new Map<string, number>()
  for (let i = 0; i < keys.length; i++) {
    index.set(keys[i]!, i)
  }
  node.keyIndex = index
}

/** Clears cached UTF-8 chunk buffers on `node`; narrows to one chunk on in-place updates or tail appends. */
export function invalidatePartsNodeHashCache(
  node: PartsNode,
  key?: string,
  appendedIndex?: number,
  structuralNonLeaf = false
): void {
  if (structuralNonLeaf) {
    node.flatLeaves = undefined
  }
  if (!node.chunkBuffers) {
    return
  }
  if (key !== undefined && appendedIndex !== undefined) {
    node.chunkBuffers[appendedIndex >> PARTS_HASH_CHUNK_SHIFT] = undefined
    node.keyIndex?.set(key, appendedIndex)
    return
  }
  if (key !== undefined && node.keyIndex) {
    const index = node.keyIndex.get(key)
    if (index !== undefined) {
      node.chunkBuffers[index >> PARTS_HASH_CHUNK_SHIFT] = undefined
      return
    }
  }
  node.chunkBuffers = undefined
  node.keyIndex = undefined
}

/** Updates `node.keys`, `keyIndex`, and `chunkBuffers` on key removal, preserving prefix chunks (and O(1) on tail remove). */
export function invalidatePartsNodeOnRemove(node: PartsNode, key: string): void {
  if (node.keys && node.keyIndex) {
    const index = node.keyIndex.get(key)
    if (index !== undefined) {
      if (index === node.keys.length - 1) {
        node.keys.pop()
        node.keyIndex.delete(key)
        if (node.chunkBuffers) {
          const chunk = index >> PARTS_HASH_CHUNK_SHIFT
          if ((index & (PARTS_HASH_CHUNK_KEYS - 1)) === 0) {
            node.chunkBuffers.length = chunk
          } else {
            node.chunkBuffers[chunk] = undefined
          }
        }
        return
      }
      if (node.chunkBuffers) {
        node.chunkBuffers.length = index >> PARTS_HASH_CHUNK_SHIFT
      }
      node.keys = undefined
      node.keyIndex = undefined
      return
    }
  }
  node.keys = undefined
  node.chunkBuffers = undefined
  node.keyIndex = undefined
}

/** Emits `[startIndex..keys.length)` of a flat leaf container via cached UTF-8 chunk Buffers. */
export function emitFlatLeafNodeTail(args: {
  node: PartsNode
  keys: readonly string[]
  startIndex: number
  append: (text: string) => void
  emitBuffer: (buf: Buffer) => void
  onLeaves: (count: number, lastKey: string, lastIndex: number) => void
  onChunk?: (reused: boolean) => void
}): boolean {
  const { node, keys, startIndex, append, emitBuffer, onLeaves, onChunk } = args
  if (keys.length === 0 || !isFlatLeafPartsNode(node, keys)) {
    return false
  }
  let cursor = startIndex
  if (cursor >= keys.length) {
    return true
  }
  const firstBoundary = Math.min(
    keys.length,
    cursor === 0 ? 0 : Math.ceil(cursor / PARTS_HASH_CHUNK_KEYS) * PARTS_HASH_CHUNK_KEYS
  )
  for (let i = cursor; i < firstBoundary; i++) {
    const key = keys[i]!
    const child = node.children[key]!
    if (isPartsNode(child)) {
      return false
    }
    append(
      i > 0 ? `,${JSON.stringify(key)}:${child.payload}` : `${JSON.stringify(key)}:${child.payload}`
    )
    onLeaves(1, key, i)
  }
  cursor = firstBoundary
  if (cursor >= keys.length) {
    return true
  }
  const chunkCount = Math.ceil(keys.length / PARTS_HASH_CHUNK_KEYS)
  const chunks = (node.chunkBuffers ??= Array.from({ length: chunkCount }))
  if (chunks.length < chunkCount) {
    chunks.length = chunkCount
  }
  ensurePartsNodeKeyIndex(node, keys)
  for (let c = cursor >> PARTS_HASH_CHUNK_SHIFT; c < chunkCount; c++) {
    const start = c * PARTS_HASH_CHUNK_KEYS
    const end = Math.min(keys.length, start + PARTS_HASH_CHUNK_KEYS)
    const cached = chunks[c]
    const buf = cached ?? (chunks[c] = buildFlatLeafChunkBuffer(node, keys, start, end))
    onChunk?.(cached !== undefined)
    emitBuffer(buf)
    onLeaves(end - start, keys[end - 1]!, end - 1)
  }
  return true
}
