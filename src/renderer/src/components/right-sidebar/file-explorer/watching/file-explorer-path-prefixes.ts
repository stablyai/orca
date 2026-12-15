/** Parent of a normalized path, or null at a filesystem root ('/', 'c:/'). */
export function parentPathKey(key: string): string | null {
  const slash = key.lastIndexOf('/')
  if (slash === -1 || key === '/' || (slash === 2 && key.length === 3 && key[1] === ':')) {
    return null
  }
  if (slash === 0) {
    return '/'
  }
  return slash === 2 && key[1] === ':' ? key.slice(0, 3) : key.slice(0, slash)
}

/**
 * Visits a normalized path and then each ancestor up to its root, stopping when `visit` returns
 * true. This is the only walk batch resolution does, so its cost is the path's depth.
 */
export function forEachPathPrefix(
  key: string | null,
  visit: (prefix: string) => boolean | void
): void {
  for (let current = key; current !== null; current = parentPathKey(current)) {
    if (visit(current) === true) {
      return
    }
  }
}
