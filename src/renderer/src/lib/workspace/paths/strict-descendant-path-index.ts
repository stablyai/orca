import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'

const SLASH_CHAR_CODE = '/'.charCodeAt(0)
const COLON_CHAR_CODE = ':'.charCodeAt(0)

function isAsciiLetter(charCode: number): boolean {
  return (charCode >= 65 && charCode <= 90) || (charCode >= 97 && charCode <= 122)
}

/** Every normalized parent path R !== C for which isPathInsideOrEqual(R, C) holds. */
export function collectStrictAncestorPaths(normalizedPath: string): string[] {
  const ancestors: string[] = []
  let hasRootSlash = false
  for (let i = 0; i < normalizedPath.length; i += 1) {
    if (normalizedPath.charCodeAt(i) !== SLASH_CHAR_CODE) {
      continue
    }
    const prefix = normalizedPath.slice(0, i)
    if (prefix === '/') {
      hasRootSlash = true
    }
    ancestors.push(prefix)
  }
  if (
    !hasRootSlash &&
    normalizedPath.length > 1 &&
    normalizedPath.charCodeAt(0) === SLASH_CHAR_CODE
  ) {
    ancestors.push('/')
  }
  if (
    normalizedPath.length > 3 &&
    normalizedPath.charCodeAt(1) === COLON_CHAR_CODE &&
    normalizedPath.charCodeAt(2) === SLASH_CHAR_CODE &&
    isAsciiLetter(normalizedPath.charCodeAt(0))
  ) {
    ancestors.push(normalizedPath.slice(0, 3))
  }
  return ancestors
}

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
