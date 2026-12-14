const MAX_ARRAY_INDEX = 0xffff_fffe

export type SnapshotKey = string | symbol

export function readOnlyDescriptor(value: unknown): PropertyDescriptor {
  return { value, writable: false, enumerable: true, configurable: true }
}

/** Materialize own enumerable string & symbol properties once using exact CopyDataProperties semantics. */
export function materializeOwnEnumerable(source: object): Record<SnapshotKey, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype object stores all own enumerable string/symbol keys (including __proto__) as data properties.
  return Object.assign(Object.create(null), source) as Record<SnapshotKey, unknown>
}

function arrayIndexValue(key: SnapshotKey): number {
  if (typeof key !== 'string' || key.length === 0 || key.length > 10) {
    return -1
  }
  const first = key.charCodeAt(0)
  if (first < 48 || first > 57 || (first === 48 && key.length > 1)) {
    return -1
  }
  const num = Number(key)
  return Number.isInteger(num) && num >= 0 && num <= MAX_ARRAY_INDEX && String(num) === key
    ? num
    : -1
}

/** Insert a newly added key into an ECMAScript OrdinaryOwnPropertyKeys-ordered key list. */
export function insertKeyInOrder(order: SnapshotKey[], key: SnapshotKey): void {
  if (typeof key === 'symbol') {
    order.push(key)
    return
  }
  const idx = arrayIndexValue(key)
  if (idx >= 0) {
    let pos = 0
    while (pos < order.length) {
      const existing = arrayIndexValue(order[pos])
      if (existing < 0 || existing > idx) {
        break
      }
      pos += 1
    }
    order.splice(pos, 0, key)
    return
  }
  let pos = order.length
  while (pos > 0 && typeof order[pos - 1] === 'symbol') {
    pos -= 1
  }
  order.splice(pos, 0, key)
}

export function sameKeyOrder(a: readonly SnapshotKey[], b: readonly SnapshotKey[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}
