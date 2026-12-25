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
import { isPlainRecord } from '../../../../shared/validation/plain-record'

export type { PartsTreeNestedAppend } from './profile-state-parts-tree-nested-append'
export {
  isPartsNode,
  partsNodeKeys,
  type PartsLeaf,
  type PartsNode
} from './profile-state-parts-tree-node'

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

/** The same leaves splitProfileStateDomainValue stores, built from a value parsed from JSON. */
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
  let simple = hasAnyOwnKey(root.children)
  const updated = new Map<string, PartsLeaf>()
  const appended = new Map<string, PartsLeaf>()
  const nestedAppends: PartsTreeNestedAppend[] = []
  const nestedAppendByKey = new Map<string, PartsTreeNestedAppend>()
  const removed = new Set<string>()
  for (const operation of patch.operations) {
    if (operation.kind === 'order') {
      const target = nodeAt(root, operation.path)
      if (target.expandedEmpty) {
        simple = false
      }
      const { node } = target
      const current = node.children
      const currentKeys = partsNodeKeys(node)
      if (
        currentKeys.length !== operation.keys.length ||
        !operation.keys.every((entry) => Object.hasOwn(current, entry))
      ) {
        throw new Error('Profile state patch order does not cover its object')
      }
      const ordered: Record<string, PartsNode | PartsLeaf> = {}
      for (const entry of operation.keys) {
        defineOwn(ordered, entry, current[entry])
      }
      if (Object.keys(ordered).some((entry, index) => entry !== operation.keys[index])) {
        throw new Error('Profile state patch order is not native JSON order')
      }
      if (currentKeys.some((entry, index) => entry !== operation.keys[index])) {
        changed = true
        simple = false
      }
      node.children = ordered
      node.keys = [...operation.keys]
      invalidatePartsNodeHashCache(node)
      continue
    }
    const parentPath = operation.path.slice(0, -1)
    const parentTarget = nodeAt(root, parentPath)
    if (parentTarget.expandedEmpty) {
      simple = false
    }
    const parent = parentTarget.node
    const key = operation.path.at(-1)!
    if (operation.kind === 'remove') {
      if (!Object.hasOwn(parent.children, key)) {
        throw new Error('Profile state patch removal is missing')
      }
      const previous = parent.children[key]!
      delete parent.children[key]
      if (isPartsNode(previous)) {
        parent.keys = undefined
        invalidatePartsNodeHashCache(parent, undefined, undefined, true)
      } else {
        invalidatePartsNodeOnRemove(parent, key)
      }
      changed = true
      if (isPartsNode(previous) || !hasAnyOwnKey(parent.children)) {
        simple = false
      } else if (simple) {
        const partKey = JSON.stringify(operation.path)
        if (nestedAppendByKey.has(partKey)) {
          simple = false
        } else if (appended.has(partKey)) {
          appended.delete(partKey)
        } else {
          updated.delete(partKey)
          removed.add(partKey)
        }
      }
      continue
    }
    const next = partsEntryFromValue(operation.value, depth - operation.path.length)
    const previous = Object.hasOwn(parent.children, key) ? parent.children[key] : undefined
    if (
      previous &&
      !isPartsNode(previous) &&
      !isPartsNode(next) &&
      previous.payload === next.payload
    ) {
      continue
    }
    const partKey = simple ? JSON.stringify(operation.path) : undefined
    const nestedAnchor =
      simple &&
      previous === undefined &&
      !isPartsNode(next) &&
      operation.path.length > 1 &&
      !isArrayIndexKey(key) &&
      !removed.has(partKey!)
        ? resolveNestedAppendAnchor(root, parent, parentPath)
        : undefined
    defineOwn(parent.children, key, next)
    changed = true
    if (previous === undefined) {
      if (!isArrayIndexKey(key)) {
        parent.keys?.push(key)
        if (!isPartsNode(next) && parent.keys) {
          invalidatePartsNodeHashCache(parent, key, parent.keys.length - 1)
        } else {
          invalidatePartsNodeHashCache(parent, undefined, undefined, isPartsNode(next))
        }
      } else {
        parent.keys = undefined
        invalidatePartsNodeHashCache(parent, undefined, undefined, isPartsNode(next))
      }
    } else if (!isPartsNode(next) && !isPartsNode(previous)) {
      invalidatePartsNodeHashCache(parent, key)
    } else {
      invalidatePartsNodeHashCache(parent, undefined, undefined, true)
    }
    if (isPartsNode(next) || (previous !== undefined && isPartsNode(previous))) {
      simple = false
    } else if (simple) {
      if (previous !== undefined) {
        if (appended.has(partKey!)) {
          appended.set(partKey!, next)
        } else if (nestedAppendByKey.has(partKey!)) {
          nestedAppendByKey.get(partKey!)!.leaf = next
        } else {
          updated.set(partKey!, next)
        }
      } else if (operation.path.length === 1 && !isArrayIndexKey(key) && !removed.has(partKey!)) {
        appended.set(partKey!, next)
      } else if (nestedAnchor) {
        const entry: PartsTreeNestedAppend = {
          key: partKey!,
          leaf: next,
          afterKey: nestedAnchor.afterKey,
          beforeKey: nestedAnchor.beforeKey
        }
        nestedAppends.push(entry)
        nestedAppendByKey.set(partKey!, entry)
      } else {
        simple = false
      }
    }
  }
  return {
    changed,
    ...(simple ? { leafDelta: { updated, appended, nestedAppends, removed } } : {})
  }
}

/** A stored part with its row key, JSON.stringify(path). */
export type PartsTreePart = ProfileStateDocumentPathPart & { key: string; hash: string }

/** Depth-first stored parts, exactly as splitProfileStateDomainValue orders them. */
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
