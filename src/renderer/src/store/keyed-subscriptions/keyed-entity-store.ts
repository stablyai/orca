import { readRecordChanges } from '../record-transitions/keyed-record-change-reads'

export type KeyedEntityChangeSource = 'live' | 'store-sync'
export type KeyedEntityChangeListener = (
  changedKeys: ReadonlySet<string> | null,
  source: KeyedEntityChangeSource
) => void

/**
 * Returns keys whose value reference changed between two record snapshots, using addressed
 * transition metadata when available and falling back to shallow key diffing so untouched keys
 * survive unannotated top-level clones.
 */
export function changedRecordKeys<T>(
  previous: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>
): string[] {
  const changes = readRecordChanges(next, previous)
  if (changes?.kind === 'addressed') {
    return Array.from(changes.keys)
  }
  if (changes === null) {
    return []
  }
  const keys: string[] = []
  for (const key in previous) {
    if (
      Object.hasOwn(previous, key) &&
      (!Object.hasOwn(next, key) || next[key] !== previous[key])
    ) {
      keys.push(key)
    }
  }
  for (const key in next) {
    if (Object.hasOwn(next, key) && !Object.hasOwn(previous, key)) {
      keys.push(key)
    }
  }
  return keys
}

/**
 * Per-key external store: writing one key wakes only subscribers for that key (plus any
 * explicit aggregate observers), never unrelated store subscribers, and drops empty buckets
 * on unsubscribe so closed tabs/worktrees retain zero listeners.
 */
export class KeyedEntityStore<T> {
  private readonly values = new Map<string, T>()
  private readonly keyListeners = new Map<string, Set<() => void>>()
  private readonly anyListeners = new Set<KeyedEntityChangeListener>()
  private version = 0

  get(key: string): T | undefined {
    return this.values.get(key)
  }

  has(key: string): boolean {
    return this.values.has(key)
  }

  get size(): number {
    return this.values.size
  }

  getVersion(): number {
    return this.version
  }

  keys(): IterableIterator<string> {
    return this.values.keys()
  }

  entries(): IterableIterator<[string, T]> {
    return this.values.entries()
  }

  keyListenerCount(key: string): number {
    return this.keyListeners.get(key)?.size ?? 0
  }

  totalKeyListenerCount(): number {
    let total = 0
    for (const listeners of this.keyListeners.values()) {
      total += listeners.size
    }
    return total
  }

  anyListenerCount(): number {
    return this.anyListeners.size
  }

  subscribeKey(key: string, listener: () => void): () => void {
    let registered = this.keyListeners.get(key)
    if (!registered) {
      registered = new Set()
      this.keyListeners.set(key, registered)
    }
    registered.add(listener)
    const owned = registered
    return () => {
      owned.delete(listener)
      if (owned.size === 0 && this.keyListeners.get(key) === owned) {
        this.keyListeners.delete(key)
      }
    }
  }

  subscribeAny(listener: KeyedEntityChangeListener): () => void {
    this.anyListeners.add(listener)
    return () => {
      this.anyListeners.delete(listener)
    }
  }

  set(key: string, value: T, isEqual: (a: T, b: T) => boolean = Object.is): boolean {
    if (this.values.has(key) && isEqual(this.values.get(key)!, value)) {
      return false
    }
    this.values.set(key, value)
    this.version += 1
    this.emit(new Set([key]))
    return true
  }

  delete(key: string): boolean {
    if (!this.values.delete(key)) {
      return false
    }
    this.version += 1
    this.emit(new Set([key]))
    return true
  }

  applyBatch(
    entries: Iterable<readonly [string, T | undefined]>,
    isEqual: (a: T, b: T) => boolean = Object.is,
    source: KeyedEntityChangeSource = 'live'
  ): Set<string> {
    const changed = new Set<string>()
    for (const [key, value] of entries) {
      if (value === undefined) {
        if (this.values.delete(key)) {
          changed.add(key)
        }
        continue
      }
      if (this.values.has(key) && isEqual(this.values.get(key)!, value)) {
        continue
      }
      this.values.set(key, value)
      changed.add(key)
    }
    if (changed.size > 0) {
      this.version += 1
      this.emit(changed, false, source)
    }
    return changed
  }

  deleteKeys(keys: Iterable<string>): Set<string> {
    const changed = new Set<string>()
    for (const key of keys) {
      if (this.values.delete(key)) {
        changed.add(key)
      }
    }
    if (changed.size > 0) {
      this.version += 1
      this.emit(changed)
    }
    return changed
  }

  moveKey(fromKey: string, toKey: string): boolean {
    if (fromKey === toKey || !this.values.has(fromKey)) {
      return false
    }
    const value = this.values.get(fromKey)!
    this.values.delete(fromKey)
    this.values.set(toKey, value)
    this.version += 1
    this.emit(new Set([fromKey, toKey]))
    return true
  }

  reset(next?: Readonly<Record<string, T>>): void {
    const changed = new Set<string>()
    if (!next) {
      if (this.values.size === 0) {
        return
      }
      for (const key of this.values.keys()) {
        changed.add(key)
      }
      this.values.clear()
    } else {
      for (const key of this.values.keys()) {
        if (!Object.hasOwn(next, key)) {
          this.values.delete(key)
          changed.add(key)
        }
      }
      for (const key in next) {
        if (!Object.hasOwn(next, key)) {
          continue
        }
        const value = next[key]
        if (!this.values.has(key) || !Object.is(this.values.get(key), value)) {
          this.values.set(key, value)
          changed.add(key)
        }
      }
    }
    if (changed.size > 0) {
      this.version += 1
      this.emit(changed, true)
    }
  }

  notifyKeys(
    keys: Iterable<string>,
    wholesale = false,
    source: KeyedEntityChangeSource = 'store-sync'
  ): void {
    const changed = new Set(keys)
    if (!wholesale && changed.size === 0) {
      return
    }
    this.version += 1
    if (wholesale) {
      for (const key of this.keyListeners.keys()) {
        changed.add(key)
      }
    }
    this.emit(changed, wholesale, source)
  }

  private emit(
    changedKeys: ReadonlySet<string>,
    wholesale = false,
    source: KeyedEntityChangeSource = 'live'
  ): void {
    // Collect before invoking so listeners unsubscribed mid-dispatch are skipped safely.
    const keyed: [Set<() => void>, () => void][] = []
    for (const key of changedKeys) {
      const registered = this.keyListeners.get(key)
      if (!registered) {
        continue
      }
      for (const listener of registered) {
        keyed.push([registered, listener])
      }
    }
    const anyPayload = wholesale ? null : changedKeys
    for (const listener of Array.from(this.anyListeners)) {
      if (this.anyListeners.has(listener)) {
        try {
          listener(anyPayload, source)
        } catch (error) {
          console.error('Keyed store observer failed', error)
        }
      }
    }
    for (const [registered, listener] of keyed) {
      if (registered.has(listener)) {
        try {
          listener()
        } catch (error) {
          console.error('Keyed store listener failed', error)
        }
      }
    }
  }
}
