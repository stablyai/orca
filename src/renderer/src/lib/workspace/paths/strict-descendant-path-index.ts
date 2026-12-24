import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'

import { collectStrictAncestorPaths } from '../../../../../shared/file-access/strict-ancestor-paths'
export { collectStrictAncestorPaths }

/** Index a descendant at each of its strict ancestors so a lookup only reads the requested path's bucket. */
export class StrictDescendantPathIndex<T extends { path: string }> {
  private readonly keysByDescendant = new Map<T, readonly string[]>()
  private readonly descendantsByAncestor = new Map<string, Set<T>>()

  constructor(
    private readonly qualifyPath: (scope: string, path: string) => string = (_, path) => path
  ) {}

  add(descendant: T, scope = ''): boolean {
    if (this.keysByDescendant.has(descendant)) {
      return false
    }
    const ancestorKeys = collectStrictAncestorPaths(
      normalizeRuntimePathForComparison(descendant.path)
    ).map((ancestorPath) => this.qualifyPath(scope, ancestorPath))
    this.keysByDescendant.set(descendant, ancestorKeys)
    for (const key of ancestorKeys) {
      let bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        bucket = new Set()
        this.descendantsByAncestor.set(key, bucket)
      }
      bucket.add(descendant)
    }
    return true
  }

  remove(descendant: T): boolean {
    const ancestorKeys = this.keysByDescendant.get(descendant)
    if (!ancestorKeys) {
      return false
    }
    this.keysByDescendant.delete(descendant)
    for (const key of ancestorKeys) {
      const bucket = this.descendantsByAncestor.get(key)
      if (!bucket) {
        continue
      }
      bucket.delete(descendant)
      if (bucket.size === 0) {
        this.descendantsByAncestor.delete(key)
      }
    }
    return true
  }

  clear(): void {
    this.keysByDescendant.clear()
    this.descendantsByAncestor.clear()
  }

  hasBlockingDescendants(path: string, scope = ''): boolean {
    return (
      this.descendantsByAncestor.size > 0 &&
      this.descendantsByAncestor.has(this.pathKey(scope, path))
    )
  }

  findBlockingDescendants(path: string, scope = ''): T[] {
    const bucket = this.descendantsByAncestor.get(this.pathKey(scope, path))
    return bucket ? Array.from(bucket) : []
  }

  values(): IterableIterator<T> {
    return this.keysByDescendant.keys()
  }

  private pathKey(scope: string, path: string): string {
    return this.qualifyPath(scope, normalizeRuntimePathForComparison(path))
  }
}
