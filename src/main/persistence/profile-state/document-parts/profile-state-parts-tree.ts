import { hashProfileStatePayload } from '../documents/profile-state-document-validation'
import type { PreparedProfileStateDomainPatch } from '../documents/profile-state-domain-patches'
import type { ProfileStateDocumentPathPart } from './profile-state-document-parts'
import {
  resolveNestedAppendAnchor,
  type PartsTreeNestedAppend
} from './profile-state-parts-tree-nested-append'
import {
  invalidatePartsNodeHashCache,
  invalidatePartsNodeOnRemove,
  isPartsNode,
  partsNodeKeys,
  type PartsLeaf,
  type PartsNode
} from './profile-state-parts-tree-node'
import { isPlainRecord } from '#shared/validation/plain-record'

export { isPartsNode, partsNodeKeys, type PartsNode } from './profile-state-parts-tree-node'

/** Simple leaf-only mutations that can update SQLite rows and hash checkpoints without a full tree walk. */
export type PartsTreeLeafDelta = {
  /** Existing leaves whose payload changed in place (ordinal unchanged). */
  readonly updated: Map<string, PartsLeaf>
  /** New depth-1 non-array-index leaves appended at the end of root. */
  readonly appended: Map<string, PartsLeaf>
  /** New nested non-array-index leaves appended at the end of an existing parent. */
  readonly nestedAppends: readonly PartsTreeNestedAppend[]
  /** Existing leaves removed without emptying their parent (other ordinals unchanged). */
  readonly removed: Set<string>
}

export type PartsTreePatchResult = {
  readonly changed: boolean
  /** Present when every mutation is an in-place leaf update, non-emptying leaf remove, or root append. */
  readonly leafDelta?: PartsTreeLeafDelta
}

const EMPTY_OBJECT = '{}'
const EMPTY_OBJECT_HASH = hashProfileStatePayload(EMPTY_OBJECT)

function isArrayIndexKey(key: string): boolean {
  const parsed = Number(key)
  return Number.isInteger(parsed) && parsed >= 0 && parsed < 0xffff_ffff && String(parsed) === key
}

function hasAnyOwnKey(record: Record<string, unknown>): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

export function partsLeaf(payload: string, hash = hashProfileStatePayload(payload)): PartsLeaf {
  return { payload, hash }
}

// Plain assignment of "__proto__" would replace the prototype instead of adding the key.
function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  })
}

/** The same leaves splitProfileStateDomainPathParts stores, built from a value parsed from JSON. */
function partsEntryFromValue(value: unknown, remaining: number): PartsNode | PartsLeaf {
  if (remaining > 0 && isPlainRecord(value) && Object.keys(value).length > 0) {
    const node: PartsNode = { children: {} }
    for (const [key, child] of Object.entries(value)) {
      defineOwn(node.children, key, partsEntryFromValue(child, remaining - 1))
    }
    return node
  }
  return partsLeaf(JSON.stringify(value))
}

/** Rebuilds the tree from stored parts in document order; each part's hash was already checked. */
export function partsTreeFromStoredParts(
  parts: Iterable<{ path: readonly string[]; leaf: PartsLeaf }>
): PartsNode {
  const root: PartsNode = { children: {} }
  for (const { path, leaf } of parts) {
    if (path.length === 0) {
      // An empty domain is stored as one `{}` root part; anything else cannot take a patch.
      if (leaf.payload !== EMPTY_OBJECT) {
        throw new Error('Profile state patch base is not an object')
      }
      continue
    }
    let node = root
    for (const key of path.slice(0, -1)) {
      const next = Object.hasOwn(node.children, key) ? node.children[key] : undefined
      if (next === undefined) {
        const created: PartsNode = { children: {} }
        defineOwn(node.children, key, created)
        node = created
      } else if (isPartsNode(next)) {
        node = next
      } else {
        throw new Error('Profile state parts overlap')
      }
    }
    defineOwn(node.children, path.at(-1)!, leaf)
  }
  return root
}

/** A container at `path`, turning a stored empty-object leaf back into one. */
function nodeAt(
  root: PartsNode,
  path: readonly string[]
): { node: PartsNode; expandedEmpty: boolean } {
  let node = root
  let expandedEmpty = false
  for (const key of path) {
    if (!Object.hasOwn(node.children, key)) {
      throw new Error('Profile state patch parent is missing')
    }
    const next = node.children[key]!
    if (isPartsNode(next)) {
      node = next
    } else if (next.payload === EMPTY_OBJECT) {
      const emptied: PartsNode = { children: {} }
      defineOwn(node.children, key, emptied)
      invalidatePartsNodeHashCache(node, undefined, undefined, true)
      node = emptied
      expandedEmpty = true
    } else {
      throw new Error('Profile state patch parent is not an object')
    }
  }
  return { node, expandedEmpty }
}

/** Collects a patch's leaf changes for as long as SQLite can apply them without re-scanning all parts. */
class LeafDeltaTracker {
  private readonly updated = new Map<string, PartsLeaf>()
  private readonly appended = new Map<string, PartsLeaf>()
  private readonly nestedAppends = new Map<string, PartsTreeNestedAppend>()
  private readonly removed = new Set<string>()

  constructor(private readonly root: PartsNode) {}

  /** Each record method returns false when the change needs a full re-scan. */
  recordRemoval(path: readonly string[]): boolean {
    const partKey = JSON.stringify(path)
    if (this.nestedAppends.has(partKey)) {
      return false
    }
    if (!this.appended.delete(partKey)) {
      this.updated.delete(partKey)
      this.removed.add(partKey)
    }
    return true
  }

  recordUpdate(path: readonly string[], leaf: PartsLeaf): boolean {
    const partKey = JSON.stringify(path)
    const nestedAppend = this.nestedAppends.get(partKey)
    if (nestedAppend) {
      nestedAppend.leaf = leaf
    } else {
      const target = this.appended.has(partKey) ? this.appended : this.updated
      target.set(partKey, leaf)
    }
    return true
  }

  /** Call before the leaf joins `parent`: a nested one is placed after the parent's current last leaf. */
  recordInsertion(path: readonly string[], leaf: PartsLeaf, parent: PartsNode): boolean {
    const partKey = JSON.stringify(path)
    // An index key isn't placed last, and a re-added part's old row still exists.
    if (isArrayIndexKey(path.at(-1)!) || this.removed.has(partKey)) {
      return false
    }
    if (path.length === 1) {
      this.appended.set(partKey, leaf)
      return true
    }
    const anchor = resolveNestedAppendAnchor(this.root, parent, path.slice(0, -1))
    if (!anchor) {
      return false
    }
    this.nestedAppends.set(partKey, { key: partKey, leaf, ...anchor })
    return true
  }

  finish(): PartsTreeLeafDelta {
    const { updated, appended, nestedAppends, removed } = this
    return { updated, appended, nestedAppends: [...nestedAppends.values()], removed }
  }
}

/** `fitsDelta`: the leaf delta can still describe the patch. */
type OperationEffect = { changed: boolean; fitsDelta: boolean }
type PatchOperation<Kind> = Extract<
  PreparedProfileStateDomainPatch['operations'][number],
  { kind: Kind }
>

function applyOrder(node: PartsNode, { keys }: PatchOperation<'order'>): OperationEffect {
  const current = node.children
  const currentKeys = partsNodeKeys(node)
  if (currentKeys.length !== keys.length || !keys.every((entry) => Object.hasOwn(current, entry))) {
    throw new Error('Profile state patch order does not cover its object')
  }
  const ordered: Record<string, PartsNode | PartsLeaf> = {}
  for (const entry of keys) {
    defineOwn(ordered, entry, current[entry])
  }
  if (Object.keys(ordered).some((entry, index) => entry !== keys[index])) {
    throw new Error('Profile state patch order is not native JSON order')
  }
  const changed = currentKeys.some((entry, index) => entry !== keys[index])
  node.children = ordered
  node.keys = [...keys]
  invalidatePartsNodeHashCache(node)
  return { changed, fitsDelta: !changed }
}

function applyRemove(
  parent: PartsNode,
  { path }: PatchOperation<'remove'>,
  delta: LeafDeltaTracker | null
): OperationEffect {
  const key = path.at(-1)!
  if (!Object.hasOwn(parent.children, key)) {
    throw new Error('Profile state patch removal is missing')
  }
  const previous = parent.children[key]!
  delete parent.children[key]
  if (isPartsNode(previous)) {
    parent.keys = undefined
    invalidatePartsNodeHashCache(parent, undefined, undefined, true)
    return { changed: true, fitsDelta: false }
  }
  invalidatePartsNodeOnRemove(parent, key)
  const fitsDelta = hasAnyOwnKey(parent.children) && (delta?.recordRemoval(path) ?? false)
  return { changed: true, fitsDelta }
}

function applySet(
  parent: PartsNode,
  { path, value }: PatchOperation<'set'>,
  depth: number,
  delta: LeafDeltaTracker | null
): OperationEffect {
  const key = path.at(-1)!
  const next = partsEntryFromValue(value, depth - path.length)
  const previous = Object.hasOwn(parent.children, key) ? parent.children[key] : undefined
  if (isPartsNode(next) || (previous && isPartsNode(previous))) {
    setChild(parent, key, next, previous)
    return { changed: true, fitsDelta: false }
  }
  if (previous?.payload === next.payload) {
    return { changed: false, fitsDelta: true }
  }
  const fitsDelta = previous
    ? delta?.recordUpdate(path, next)
    : delta?.recordInsertion(path, next, parent)
  setChild(parent, key, next, previous)
  return { changed: true, fitsDelta: fitsDelta ?? false }
}

/** Stores the child and drops only the cached keys and hashes it makes stale. */
function setChild(
  parent: PartsNode,
  key: string,
  next: PartsNode | PartsLeaf,
  previous: PartsNode | PartsLeaf | undefined
): void {
  defineOwn(parent.children, key, next)
  if (previous) {
    if (isPartsNode(next) || isPartsNode(previous)) {
      invalidatePartsNodeHashCache(parent, undefined, undefined, true)
    } else {
      invalidatePartsNodeHashCache(parent, key)
    }
    return
  }
  if (isArrayIndexKey(key)) {
    // JSON puts index keys first, so the key list must be rebuilt.
    parent.keys = undefined
  } else {
    parent.keys?.push(key)
  }
  if (parent.keys && !isPartsNode(next)) {
    invalidatePartsNodeHashCache(parent, key, parent.keys.length - 1)
  } else {
    invalidatePartsNodeHashCache(parent, undefined, undefined, isPartsNode(next))
  }
}

/**
 * Applies a patch to the tree in place, building only the touched entries; mirrors
 * applyProfileStateDomainPatch on the parsed value. Reports whether any part changed
 * and returns a leaf-only delta when SQLite can apply the change without re-scanning all parts.
 */
export function applyPatchToPartsTree(
  root: PartsNode,
  patch: PreparedProfileStateDomainPatch,
  depth: number
): PartsTreePatchResult {
  let changed = false
  // An empty root holds a lone '[]' placeholder row that any insertion removes.
  let delta = hasAnyOwnKey(root.children) ? new LeafDeltaTracker(root) : null
  for (const operation of patch.operations) {
    const containerPath = operation.kind === 'order' ? operation.path : operation.path.slice(0, -1)
    const { node, expandedEmpty } = nodeAt(root, containerPath)
    if (expandedEmpty) {
      delta = null
    }
    const effect =
      operation.kind === 'order'
        ? applyOrder(node, operation)
        : operation.kind === 'remove'
          ? applyRemove(node, operation, delta)
          : applySet(node, operation, depth, delta)
    changed ||= effect.changed
    if (!effect.fitsDelta) {
      delta = null
    }
  }
  return { changed, ...(delta ? { leafDelta: delta.finish() } : {}) }
}

/** A stored part with its row key, JSON.stringify(path). */
type PartsTreePart = ProfileStateDocumentPathPart & { key: string; hash: string }

/** Depth-first stored parts, exactly as splitProfileStateDomainPathParts orders them. */
export function* partsTreeParts(root: PartsNode): Generator<PartsTreePart> {
  // Keys extend the parent's prefix, so no write re-serializes every part's path.
  function* visit(node: PartsNode, path: string[], prefix: string): Generator<PartsTreePart> {
    const keys = partsNodeKeys(node)
    if (keys.length === 0) {
      yield { path, key: `${prefix}]`, payload: EMPTY_OBJECT, hash: EMPTY_OBJECT_HASH }
      return
    }
    for (const key of keys) {
      const child = node.children[key]!
      const childPath = [...path, key]
      const childPrefix = `${prefix}${path.length > 0 ? ',' : ''}${JSON.stringify(key)}`
      if (isPartsNode(child)) {
        yield* visit(child, childPath, childPrefix)
      } else {
        yield { path: childPath, key: `${childPrefix}]`, payload: child.payload, hash: child.hash }
      }
    }
  }
  yield* visit(root, [], '[')
}
