// Pure path matching for search scopes.

/** True for a cwd key that is one of `keys` or inside one. */
export function sessionSearchScopeMatcher(
  keys: readonly string[]
): (key: string | null) => boolean {
  const exact = new Set(keys)
  const children = new Set(keys.map(sessionSearchChildPrefix))
  return (key) => {
    if (key === null) {
      return false
    }
    if (exact.has(key)) {
      return true
    }
    // Why: ancestor-prefix lookups scale with this path's depth, not the number of scopes.
    for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
      if (children.has(key.slice(0, slash + 1))) {
        return true
      }
    }
    return false
  }
}

export function sessionSearchChildPrefix(key: string): string {
  return key.endsWith('/') ? key : `${key}/`
}
