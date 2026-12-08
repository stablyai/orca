import { createHash, type Hash } from 'node:crypto'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { StoredPartRow } from './profile-state-document-parts-storage'
import {
  isPartsNode,
  partsNodeKeys,
  type PartsNode,
  type PartsTreeLeafDelta
} from './profile-state-parts-tree'
import { emitFlatLeafNodeTail } from './profile-state-parts-tree-node'

const HASH_CHUNK_CHARS = 16_384
const MIN_CHECKPOINT_STRIDE = 64
const MAX_CHECKPOINTS = 256

/** SHA-256 prefix state snapshotted right after emitting the leaf at `indices`, before `,` or `}`. */
export type PartsHashCheckpoint = {
  readonly indices: readonly number[]
  readonly ordinal: number
  readonly hash: Hash
}

export type PartsTreeHashResult = {
  readonly contentHash: string
  readonly checkpoints: PartsHashCheckpoint[]
  /** Number of leaves fed into SHA-256 during this pass. */
  readonly hashedLeaves: number
  /** Cached UTF-8 leaf chunks reused directly without rebuilding JSON text. */
  readonly reusedChunkBuffers: number
  /** UTF-8 leaf chunks built and cached during this pass. */
  readonly builtChunkBuffers: number
}

/** Earliest stored ordinal invalidated by a leaf-only delta, or -Infinity when a full hash is needed. */
export function computeMinMutatedOrdinal(
  rows: ReadonlyMap<string, StoredPartRow>,
  leafDelta?: PartsTreeLeafDelta
): number {
  if (!leafDelta) {
    return -Infinity
  }
  let minOrdinal = Infinity
  for (const key of leafDelta.updated.keys()) {
    const ordinal = rows.get(key)?.ordinal
    if (ordinal === undefined) {
      return -Infinity
    }
    if (ordinal < minOrdinal) {
      minOrdinal = ordinal
    }
  }
  for (const key of leafDelta.removed) {
    const ordinal = rows.get(key)?.ordinal
    if (ordinal === undefined) {
      return -Infinity
    }
    if (ordinal < minOrdinal) {
      minOrdinal = ordinal
    }
  }
  if (leafDelta.nestedAppends.length > 0) {
    const nestedAfter = new Map(leafDelta.nestedAppends.map((entry) => [entry.key, entry.afterKey]))
    const resolvedAnchor = new Map<string, string>()
    for (const entry of leafDelta.nestedAppends) {
      let storedAnchor = resolvedAnchor.get(entry.afterKey)
      if (storedAnchor === undefined) {
        let cursor = entry.afterKey
        const chain: string[] = []
        const visited = new Set<string>()
        while (nestedAfter.has(cursor) && !resolvedAnchor.has(cursor)) {
          if (visited.has(cursor)) {
            return -Infinity
          }
          visited.add(cursor)
          chain.push(cursor)
          cursor = nestedAfter.get(cursor)!
        }
        storedAnchor = resolvedAnchor.get(cursor) ?? cursor
        for (const key of chain) {
          resolvedAnchor.set(key, storedAnchor)
        }
      }
      resolvedAnchor.set(entry.key, storedAnchor)
      const ordinal = rows.get(storedAnchor)?.ordinal
      if (ordinal === undefined) {
        return -Infinity
      }
      if (ordinal < minOrdinal) {
        minOrdinal = ordinal
      }
    }
  }
  return minOrdinal
}

function findReusableCheckpointIndex(
  checkpoints: readonly PartsHashCheckpoint[],
  minMutatedOrdinal: number
): number {
  if (checkpoints.length === 0 || minMutatedOrdinal <= -Infinity) {
    return -1
  }
  let low = 0
  let high = checkpoints.length - 1
  let best = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (checkpoints[mid]!.ordinal < minMutatedOrdinal) {
      best = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

/**
 * Computes the exact SHA-256 of the document `root` serializes to, reusing any valid prefix
 * checkpoint strictly before `minMutatedOrdinal` and refreshing suffix checkpoints along the way.
 */
export function hashPartsTreeIncremental(
  root: PartsNode,
  rows: ReadonlyMap<string, StoredPartRow>,
  previousCheckpoints: readonly PartsHashCheckpoint[] = [],
  minMutatedOrdinal = -Infinity
): PartsTreeHashResult {
  const stride = Math.max(MIN_CHECKPOINT_STRIDE, Math.ceil(rows.size / MAX_CHECKPOINTS))
  const reusableIndex = findReusableCheckpointIndex(previousCheckpoints, minMutatedOrdinal)
  const resumeFrom = reusableIndex >= 0 ? previousCheckpoints[reusableIndex] : undefined
  const checkpoints = resumeFrom ? previousCheckpoints.slice(0, reusableIndex + 1) : []
  const hash = resumeFrom ? resumeFrom.hash.copy() : createHash('sha256')

  let buffer = ''
  let hashedLeaves = 0
  let reusedChunkBuffers = 0
  let builtChunkBuffers = 0
  let sinceCheckpoint = 0

  const flush = (): void => {
    if (buffer.length > 0) {
      hash.update(buffer, 'utf8')
      buffer = ''
    }
  }

  const append = (text: string): void => {
    buffer += text
    if (buffer.length >= HASH_CHUNK_CHARS) {
      flush()
    }
  }

  const recordCheckpoint = (path: readonly string[], indices: readonly number[]): void => {
    if (sinceCheckpoint < stride) {
      return
    }
    const row = rows.get(JSON.stringify(path))
    if (row === undefined) {
      return
    }
    flush()
    checkpoints.push({
      indices: [...indices],
      ordinal: row.ordinal,
      hash: hash.copy()
    })
    sinceCheckpoint = 0
  }

  const tryEmitFlatLeafTail = (
    node: PartsNode,
    keys: readonly string[],
    startIndex: number,
    path: string[],
    indices: number[]
  ): boolean =>
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    emitFlatLeafNodeTail({
      node,
      keys,
      startIndex,
      append,
      emitBuffer: (buf) => {
        flush()
        hash.update(buf)
      },
      onChunk: (reused) => {
        if (reused) {
          reusedChunkBuffers += 1
        } else {
          builtChunkBuffers += 1
        }
      },
      onLeaves: (count, lastKey, lastIndex) => {
        hashedLeaves += count
        sinceCheckpoint += count
        if (sinceCheckpoint >= stride) {
          path.push(lastKey)
          indices.push(lastIndex)
          recordCheckpoint(path, indices)
          indices.pop()
          path.pop()
        }
      }
    })

  const emitSubtree = (node: PartsNode, path: string[], indices: number[]): void => {
    const keys = partsNodeKeys(node)
    if (keys.length === 0) {
      append('{}')
      hashedLeaves += 1
      return
    }
    append('{')
    if (tryEmitFlatLeafTail(node, keys, 0, path, indices)) {
      append('}')
      return
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      if (i > 0) {
        append(',')
      }
      append(`${JSON.stringify(key)}:`)
      const child = node.children[key]!
      path.push(key)
      indices.push(i)
      if (isPartsNode(child)) {
        emitSubtree(child, path, indices)
      } else {
        append(child.payload)
        hashedLeaves += 1
        sinceCheckpoint += 1
        recordCheckpoint(path, indices)
      }
      indices.pop()
      path.pop()
    }
    append('}')
  }

  const resumeSubtree = (
    node: PartsNode,
    stopIndices: readonly number[],
    level: number,
    path: string[],
    indices: number[]
  ): void => {
    const keys = partsNodeKeys(node)
    const stopIndex = stopIndices[level]!
    if (level < stopIndices.length - 1) {
      const key = keys[stopIndex]!
      const child = node.children[key]!
      if (!isPartsNode(child)) {
        throw new Error('Profile state hash checkpoint path does not match tree')
      }
      path.push(key)
      indices.push(stopIndex)
      resumeSubtree(child, stopIndices, level + 1, path, indices)
      indices.pop()
      path.pop()
    }
    if (tryEmitFlatLeafTail(node, keys, stopIndex + 1, path, indices)) {
      append('}')
      return
    }
    for (let i = stopIndex + 1; i < keys.length; i++) {
      const key = keys[i]!
      append(`,${JSON.stringify(key)}:`)
      const child = node.children[key]!
      path.push(key)
      indices.push(i)
      if (isPartsNode(child)) {
        emitSubtree(child, path, indices)
      } else {
        append(child.payload)
        hashedLeaves += 1
        sinceCheckpoint += 1
        recordCheckpoint(path, indices)
      }
      indices.pop()
      path.pop()
    }
    append('}')
  }

  if (resumeFrom) {
    resumeSubtree(root, resumeFrom.indices, 0, [], [])
  } else {
    emitSubtree(root, [], [])
  }
  flush()
  return {
    contentHash: hash.digest('hex'),
    checkpoints,
    hashedLeaves,
    reusedChunkBuffers,
    builtChunkBuffers
  }
}

export {
  hashPartsTreeUncached,
  serializePartsTreeUncached
} from './profile-state-parts-tree-uncached'
