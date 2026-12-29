import type { SnapshotKey } from '../chunked-snapshot'

/** Lightweight synchronous overlay for staging: reads patch then base, writes into patch without cloning all 1,400+ keys. */
export function createDraftOverlay<Base extends object, Patch extends object>(
  base: Base,
  patch: Patch
): unknown extends Patch ? Base : Base & Patch {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy stages writes into its own mutable patch object.
  const staged = patch as unknown as Record<SnapshotKey, unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents base overlaid with mutable patch writes during synchronous transaction staging.
  return new Proxy(patch, {
    // The draft exposes virtual base properties, so its target must stay extensible.
    preventExtensions: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    setPrototypeOf: () => false,
    getPrototypeOf: () => Object.prototype,
    get(_target, prop) {
      if (Object.hasOwn(staged, prop)) {
        return staged[prop]
      }
      return Reflect.get(base, prop)
    },
    set(_target, prop, value) {
      staged[prop] = value
      return true
    },
    has(_target, prop) {
      return Object.hasOwn(staged, prop) || prop in base
    },
    ownKeys() {
      const baseKeys = Reflect.ownKeys(base)
      const patchKeys = Reflect.ownKeys(staged)
      if (patchKeys.length === 0) {
        return baseKeys
      }
      const seen = new Set<SnapshotKey>(baseKeys)
      const merged: SnapshotKey[] = [...baseKeys]
      for (let i = 0; i < patchKeys.length; i += 1) {
        const key = patchKeys[i]
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(key)
        }
      }
      return merged
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (Object.hasOwn(staged, prop)) {
        return { value: staged[prop], writable: true, enumerable: true, configurable: true }
      }
      const desc = Reflect.getOwnPropertyDescriptor(base, prop)
      return desc ? { ...desc, writable: true, configurable: true } : undefined
    }
  }) as unknown as unknown extends Patch ? Base : Base & Patch
}
