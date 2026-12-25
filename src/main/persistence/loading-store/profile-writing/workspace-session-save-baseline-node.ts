import { types } from 'node:util'
import type { ProfileStateDomainPatchOperation } from '../../profile-state/documents/profile-state-domain-patches'
import { savedEntryJsonEqual } from './saved-entry-json-equality'

/** One saved value; published sessions replace every container on the edited path so unchanged
 *  subtrees can be reused by identity under main-owned layout. A content-compared domain keeps only
 *  each entry's JSON (`content`), never the values. */
export type SavedNode = {
  value?: unknown
  keys?: string[]
  children?: SavedNode[]
  json?: string
  content?: string
}

// Anything JSON.stringify would not write as a plain key list is compared and saved whole.
export function isPlainContainer(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return (
    (prototype === Object.prototype || prototype === null) &&
    !('toJSON' in value && typeof value.toJSON === 'function')
  )
}

export function serializableKeys(value: Record<string, unknown>): string[] {
  const keys: string[] = []
  for (const key of Object.keys(value)) {
    const child = value[key]
    // JSON.stringify drops these members.
    if (child !== undefined && typeof child !== 'function' && typeof child !== 'symbol') {
      keys.push(key)
    }
  }
  return keys
}

export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

function findReusedContainerMismatch(
  value: Record<string, unknown>,
  previous: SavedNode,
  path: string[]
): string | null {
  const prevKeys = previous.keys!
  const prevChildren = previous.children!
  const currentKeys = serializableKeys(value)
  if (!sameKeys(currentKeys, prevKeys)) {
    return `Saved session container ${JSON.stringify(path)} was edited in place; replace every container on the path or clear the save baseline`
  }
  for (let index = 0; index < prevKeys.length; index++) {
    const key = prevKeys[index]!
    const childValue = value[key]
    const prevChild = prevChildren[index]!
    if (!Object.is(childValue, prevChild.value)) {
      return `Saved session entry ${JSON.stringify([...path, key])} was edited in place; replace every container on the path or clear the save baseline`
    }
    if (prevChild.keys && prevChild.children) {
      if (!isPlainContainer(childValue)) {
        return `Saved session container ${JSON.stringify([...path, key])} was edited in place; replace every container on the path or clear the save baseline`
      }
      const nested = findReusedContainerMismatch(childValue, prevChild, [...path, key])
      if (nested !== null) {
        return nested
      }
    } else if (prevChild.json !== undefined && JSON.stringify(childValue) !== prevChild.json) {
      return `Saved session entry ${JSON.stringify([...path, key])} was edited in place; replace every container on the path or clear the save baseline`
    }
  }
  return null
}

function verifyReusedContainerUnchanged(
  value: Record<string, unknown>,
  previous: SavedNode,
  path: string[]
): void {
  const mismatch = findReusedContainerMismatch(value, previous, path)
  if (mismatch !== null) {
    throw new Error(mismatch)
  }
}

/** With `verifyReused` (tests and e2e oracles), a reused container edited in place throws. */
export function snapshotSavedNode(
  value: unknown,
  depth: number,
  previous?: SavedNode,
  reuseUnchanged = false,
  verifyReused = false,
  path: string[] = []
): SavedNode {
  if (depth === 0 || !isPlainContainer(value)) {
    return { value }
  }
  if (
    reuseUnchanged &&
    previous &&
    previous.value === value &&
    previous.keys &&
    previous.children
  ) {
    if (verifyReused) {
      verifyReusedContainerUnchanged(value, previous, path)
    }
    return previous
  }
  const prevByKey =
    reuseUnchanged && previous?.keys && previous.children && depth > 1
      ? new Map(previous.keys.map((key, index) => [key, previous.children![index]!]))
      : null
  const keys = serializableKeys(value)
  const children: SavedNode[] = []
  for (const key of keys) {
    path.push(key)
    children.push(
      snapshotSavedNode(
        value[key],
        depth - 1,
        prevByKey?.get(key),
        reuseUnchanged,
        verifyReused,
        path
      )
    )
    path.pop()
  }
  return { value, keys, children }
}

/** A depth-1 domain by each entry's JSON; null when only a whole save writes it as it should. */
export function contentSnapshotSavedNode(
  value: Record<string, unknown>,
  serializeEntry: (key: string, value: unknown) => string | undefined | null
): SavedNode | null {
  if (types.isProxy(value)) {
    return null
  }
  const keys: string[] = []
  const children: SavedNode[] = []
  for (const key of Object.keys(value)) {
    const json = serializeEntry(key, value[key])
    if (json === null) {
      return null
    }
    // The whole domain's JSON drops these entries too.
    if (json !== undefined) {
      keys.push(key)
      children.push({ content: json })
    }
  }
  return { keys, children }
}

// Tests record each captured entry's JSON so an in-place edit that skips clear() fails loudly.
export function recordSavedNodeEntryJson(node: SavedNode): void {
  if (node.children) {
    node.children.forEach(recordSavedNodeEntryJson)
  } else if (node.json === undefined) {
    node.json = JSON.stringify(node.value)
  }
}

export function diffSavedNodes(
  current: SavedNode,
  previous: SavedNode,
  path: string[],
  operations: ProfileStateDomainPatchOperation[]
): void {
  if (current === previous) {
    return
  }
  if (!current.keys || !current.children || !previous.keys || !previous.children) {
    if (current.content !== undefined) {
      // Content-compared entry: its JSON is the change, and the payload.
      if (current.content !== previous.content) {
        operations.push({ kind: 'set', path: [...path], payload: current.content })
      }
      return
    }
    if (
      import.meta.env.MODE === 'test' &&
      previous.json !== undefined &&
      Object.is(current.value, previous.value) &&
      JSON.stringify(current.value) !== previous.json
    ) {
      throw new Error(
        `Saved session entry ${JSON.stringify(path)} was edited in place; replace it or clear the save baseline`
      )
    }
    if (
      !current.keys &&
      !previous.keys &&
      !Object.is(current.value, previous.value) &&
      savedEntryJsonEqual(current.value, previous.value)
    ) {
      // A fresh copy of a stored entry (IPC clones every entry): nothing to write.
      return
    }
    if (current.keys || previous.keys || !Object.is(current.value, previous.value)) {
      operations.push({ kind: 'set', path: [...path], payload: JSON.stringify(current.value) })
    }
    return
  }
  const { keys, children } = current
  if (sameKeys(keys, previous.keys)) {
    for (let index = 0; index < keys.length; index++) {
      path.push(keys[index]!)
      diffSavedNodes(children[index]!, previous.children[index]!, path, operations)
      path.pop()
    }
    return
  }
  const before = new Map(previous.keys.map((key, index) => [key, previous.children![index]!]))
  for (let index = 0; index < keys.length; index++) {
    path.push(keys[index]!)
    const prior = before.get(keys[index]!)
    if (prior) {
      diffSavedNodes(children[index]!, prior, path, operations)
    } else {
      const child = children[index]!
      operations.push({
        kind: 'set',
        path: [...path],
        payload: child.content ?? JSON.stringify(child.value)
      })
    }
    path.pop()
  }
  const present = new Set(keys)
  const kept = previous.keys.filter((key) => {
    if (!present.has(key)) {
      operations.push({ kind: 'remove', path: [...path, key] })
    }
    return present.has(key)
  })
  // The writer appends new keys, so any other order change must be sent explicitly.
  kept.push(...keys.filter((key) => !before.has(key)))
  if (!sameKeys(keys, kept)) {
    operations.push({ kind: 'order', path: [...path], keys })
  }
}
