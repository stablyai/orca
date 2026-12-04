import type { OrchestrationDb } from '../db/orchestration-db'
import { trackProjectionKey } from './orchestration-projection-invalidations'

type Fact = { value: unknown; dependencies: readonly string[]; owners: Set<string> }

export class OrchestrationDispatchFactCache {
  private readonly facts = new Map<string, Fact>()
  private readonly dependencies = new Map<string, Set<string>>()
  private readonly owned = new Map<string, Set<string>>()
  private owner: string | undefined

  constructor(
    private readonly db: OrchestrationDb,
    private readonly transient: boolean,
    private readonly isCandidate: (id: string) => boolean
  ) {}

  releaseDirty(dirty: readonly string[]): void {
    const affected = new Set<string>()
    for (const key of dirty) {
      for (const factKey of this.dependencies.get(key) ?? []) {
        for (const owner of this.facts.get(factKey)?.owners ?? []) {
          affected.add(owner)
        }
      }
    }
    for (const owner of affected) {
      this.release(owner)
    }
  }

  withDispatch<T>(id: string, read: () => T): T {
    const previous = this.owner
    this.owner = id
    try {
      return read()
    } finally {
      this.owner = previous
    }
  }

  get(key: string): Fact | undefined {
    return this.facts.get(key)
  }

  memo<T>(
    key: string,
    dependencies: readonly string[],
    read: () => T,
    valueDependencies?: (value: T) => readonly string[]
  ): T {
    let fact = this.facts.get(key)
    if (!this.owner || !this.isCandidate(this.owner)) {
      return read()
    }
    if (!fact) {
      const value = read()
      dependencies = [...dependencies, ...(valueDependencies?.(value) ?? [])]
      fact = { value, dependencies, owners: new Set() }
      this.facts.set(key, fact)
      for (const dependency of dependencies) {
        const keys = this.dependencies.get(dependency) ?? new Set()
        if (keys.size === 0 && !this.transient) {
          trackProjectionKey(this.db, dependency, true)
        }
        keys.add(key)
        this.dependencies.set(dependency, keys)
      }
    }
    fact.owners.add(this.owner)
    const keys = this.owned.get(this.owner) ?? new Set()
    keys.add(key)
    this.owned.set(this.owner, keys)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each concrete domain key is written by one typed read function.
    return fact.value as T
  }

  private forget(key: string): void {
    const fact = this.facts.get(key)
    if (!fact) {
      return
    }
    for (const owner of fact.owners) {
      this.owned.get(owner)?.delete(key)
    }
    for (const dependency of fact.dependencies) {
      const keys = this.dependencies.get(dependency)
      keys?.delete(key)
      if (keys?.size === 0) {
        this.dependencies.delete(dependency)
        if (!this.transient) {
          trackProjectionKey(this.db, dependency, false)
        }
      }
    }
    this.facts.delete(key)
  }

  release(id: string): void {
    for (const key of this.owned.get(id) ?? []) {
      const fact = this.facts.get(key)
      fact?.owners.delete(id)
      if (fact?.owners.size === 0) {
        this.forget(key)
      }
    }
    this.owned.delete(id)
  }

  clear(): void {
    if (!this.transient) {
      // Rollback can restore SQL memberships after a failed refresh cleared the JS owners.
      this.db.db.prepare('DELETE FROM temp.orchestration_projection_tracked').run()
    }
    this.facts.clear()
    this.dependencies.clear()
    this.owned.clear()
  }
}
