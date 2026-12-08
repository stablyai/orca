import type { ProfileStateDomainPatchOperation } from '../../profile-state/documents/profile-state-domain-patches'

/** One saved value; container keys are re-read on every save. Published sessions are replaced, never
 *  edited. A content-compared domain keeps only each entry's JSON (`content`), never the values. */
export type SavedNode = {
  value?: unknown
  keys?: string[]
  children?: SavedNode[]
  values?: unknown[]
  json?: string
  content?: string
  unchangedRef?: object
  unchangedVersion?: number
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index])
}

function diffFlatValues(
  keys: readonly string[],
  values: readonly unknown[],
  prevKeys: readonly string[],
  prevValues: readonly unknown[],
  path: string[],
  operations: ProfileStateDomainPatchOperation[]
): void {
  if (sameKeys(keys, prevKeys)) {
    for (let i = 0; i < keys.length; i++) {
      if (!Object.is(values[i], prevValues[i])) {
        operations.push({
          kind: 'set',
          path: [...path, keys[i]!],
          payload: JSON.stringify(values[i])
        })
      }
    }
    return
  }
  const before = new Map(prevKeys.map((k, i) => [k, prevValues[i]]))
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    if (!before.has(key) || !Object.is(values[i], before.get(key))) {
      operations.push({ kind: 'set', path: [...path, key], payload: JSON.stringify(values[i]) })
    }
  }
  const present = new Set(keys)
  const kept = prevKeys.filter((key) => {
    if (!present.has(key)) {
      operations.push({ kind: 'remove', path: [...path, key] })
    }
    return present.has(key)
  })
  kept.push(...keys.filter((key) => !before.has(key)))
  if (!sameKeys(keys, kept)) {
    operations.push({ kind: 'order', path: [...path], keys: [...keys] })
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
  if (current.values && previous.values && current.keys && previous.keys) {
    diffFlatValues(current.keys, current.values, previous.keys, previous.values, path, operations)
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
